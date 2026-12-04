use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::path::Path;

const FILE_VISUAL_PIXELS: u32 = 64;

#[cfg(target_os = "macos")]
struct CachedIcon {
    source: String,
    at: std::time::Instant,
}
#[cfg(target_os = "macos")]
fn icon_cache() -> &'static std::sync::Mutex<std::collections::HashMap<String, CachedIcon>> {
    static CACHE: std::sync::OnceLock<
        std::sync::Mutex<std::collections::HashMap<String, CachedIcon>>,
    > = std::sync::OnceLock::new();
    CACHE.get_or_init(Default::default)
}

pub(crate) fn file_icon_key(path: &Path, metadata: &std::fs::Metadata) -> String {
    #[cfg(target_os = "macos")]
    {
        use std::{
            ffi::{c_char, c_int, c_void, CString},
            os::macos::fs::MetadataExt,
        };
        unsafe extern "C" {
            fn getxattr(
                path: *const c_char,
                name: *const c_char,
                value: *mut c_void,
                size: usize,
                position: u32,
                options: c_int,
            ) -> isize;
        }
        let mut info = [0u8; 32];
        let flags = CString::new(path.as_os_str().as_encoded_bytes())
            .ok()
            .map_or(0, |path| {
                // FinderInfo is a fixed 32-byte structure; bytes 8–9 contain Finder flags.
                let length = unsafe {
                    getxattr(
                        path.as_ptr(),
                        c"com.apple.FinderInfo".as_ptr(),
                        info.as_mut_ptr().cast(),
                        info.len(),
                        0,
                        0,
                    )
                };
                if length >= 10 {
                    u16::from_be_bytes([info[8], info[9]])
                } else {
                    0
                }
            });
        let home = std::env::var_os("HOME").map(std::path::PathBuf::from);
        let special = home.as_ref().is_some_and(|home| {
            path == home
                || [
                    "Documents",
                    "Desktop",
                    "Downloads",
                    "Pictures",
                    "Music",
                    "Movies",
                    "Public",
                    "Library",
                    "Applications",
                ]
                .iter()
                .any(|name| path == home.join(name))
        }) || path.parent() == Some(Path::new("/"))
            || path.parent() == Some(Path::new("/Volumes"));
        let extension = path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(str::to_ascii_lowercase);
        if flags & (0x0400 | 0x8000) == 0 && !metadata.file_type().is_symlink() {
            if metadata.is_dir() && !special && extension.is_none() {
                return "folder".into();
            }
            if metadata.is_file() {
                if let Some(extension) = &extension {
                    if !["icns", "ico", "alias", "webloc", "inetloc"].contains(&extension.as_str())
                    {
                        return format!("type:{extension}");
                    }
                }
            }
        }
        return format!(
            "path:{}:{}:{}",
            path.display(),
            metadata.st_ctime(),
            metadata.st_ctime_nsec()
        );
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = metadata;
        format!("path:{}", path.display())
    }
}

#[cfg(target_os = "macos")]
fn native_file_icon(path: &Path) -> Option<String> {
    use objc2::AllocAnyThread;
    use objc2_app_kit::{
        NSBitmapImageFileType, NSBitmapImageRep, NSDeviceRGBColorSpace, NSGraphicsContext,
        NSWorkspace,
    };
    use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize, NSString};
    if !path.is_absolute() {
        return None;
    }
    let metadata = std::fs::symlink_metadata(path).ok()?;
    let key = file_icon_key(path, &metadata);
    if let Some(cached) = icon_cache()
        .lock()
        .ok()?
        .get(&key)
        .filter(|cached| cached.at.elapsed() < std::time::Duration::from_secs(86400))
    {
        return Some(cached.source.clone());
    }
    let source = objc2::rc::autoreleasepool(|_| {
        let workspace = NSWorkspace::sharedWorkspace();
        #[allow(deprecated)]
        let icon = if key == "folder" {
            workspace.iconForFileType(&NSString::from_str("public.folder"))
        } else if let Some(extension) = key.strip_prefix("type:") {
            workspace.iconForFileType(&NSString::from_str(extension))
        } else {
            workspace.iconForFile(&NSString::from_str(path.to_str()?))
        };
        let size = FILE_VISUAL_PIXELS as isize;
        // Request a small owned RGBA bitmap directly instead of exporting a full TIFF icon.
        let bitmap = unsafe {
            NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(), std::ptr::null_mut(), size, size, 8, 4, true, false, NSDeviceRGBColorSpace, size * 4, 32,
        )
        }?;
        let data = bitmap.bitmapData();
        if data.is_null() {
            return None;
        }
        // The owned bitmap was allocated above with exactly size rows of size*4 bytes.
        unsafe {
            std::ptr::write_bytes(data, 0, (size * size * 4) as usize);
        }
        let context = NSGraphicsContext::graphicsContextWithBitmapImageRep(&bitmap)?;
        NSGraphicsContext::saveGraphicsState_class();
        struct Restore;
        impl Drop for Restore {
            fn drop(&mut self) {
                NSGraphicsContext::restoreGraphicsState_class();
            }
        }
        let _restore = Restore;
        NSGraphicsContext::setCurrentContext(Some(&context));
        icon.drawInRect(NSRect::new(
            NSPoint::new(0.0, 0.0),
            NSSize::new(size as f64, size as f64),
        ));
        // An empty dictionary contains no incorrectly typed property keys or values.
        let png = unsafe {
            bitmap.representationUsingType_properties(
                NSBitmapImageFileType::PNG,
                &NSDictionary::new(),
            )
        }?;
        Some(format!(
            "data:image/png;base64,{}",
            STANDARD.encode(png.to_vec())
        ))
    })?;
    if let Ok(mut cache) = icon_cache().lock() {
        if cache.len() >= 512 {
            if let Some(oldest) = cache
                .iter()
                .min_by_key(|(_, entry)| entry.at)
                .map(|(key, _)| key.clone())
            {
                cache.remove(&oldest);
            }
        }
        cache.insert(
            key,
            CachedIcon {
                source: source.clone(),
                at: std::time::Instant::now(),
            },
        );
    }
    Some(source)
}

#[derive(Default, serde::Serialize)]
pub struct FileIconBatch {
    icons: std::collections::HashMap<String, String>,
    keys: std::collections::HashMap<String, String>,
}

#[tauri::command]
pub async fn file_search_icons(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    paths: Vec<String>,
) -> Result<FileIconBatch, String> {
    if webview.label() != "main-content" || paths.len() > 512 {
        return Err("Invalid file icon request.".into());
    }
    #[cfg(target_os = "macos")]
    {
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        app.run_on_main_thread(move || {
            let mut batch = FileIconBatch::default();
            for path in paths {
                let candidate = Path::new(&path);
                if let (Ok(metadata), Some(source)) = (
                    std::fs::symlink_metadata(candidate),
                    native_file_icon(candidate),
                ) {
                    let key = file_icon_key(candidate, &metadata);
                    batch.keys.insert(path, key.clone());
                    batch.icons.insert(key, source);
                }
            }
            let _ = sender.send(batch);
        })
        .map_err(|error| error.to_string())?;
        tauri::async_runtime::spawn_blocking(move || {
            receiver.recv().map_err(|error| error.to_string())
        })
        .await
        .map_err(|error| error.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, paths);
        Ok(FileIconBatch::default())
    }
}

fn is_preview_image(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            matches!(
                extension.to_ascii_lowercase().as_str(),
                "jpg"
                    | "jpeg"
                    | "jpe"
                    | "png"
                    | "gif"
                    | "webp"
                    | "heic"
                    | "heif"
                    | "avif"
                    | "tif"
                    | "tiff"
                    | "bmp"
                    | "ico"
                    | "raw"
                    | "svg"
            )
        })
}

#[cfg(target_os = "macos")]
fn image_thumbnail(path: &Path) -> Option<String> {
    use std::os::unix::fs::DirBuilderExt;
    use std::{
        fs,
        process::{Command, Stdio},
        sync::atomic::{AtomicU64, Ordering},
        time::{Duration, Instant},
    };
    static NEXT_PREVIEW: AtomicU64 = AtomicU64::new(1);
    struct Scratch(std::path::PathBuf);
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    if !path.is_absolute() || !is_preview_image(path) || !path.is_file() {
        return None;
    }
    let path = path.canonicalize().ok()?;
    let scratch = std::env::temp_dir().join(format!(
        "station-image-preview-{}-{}",
        std::process::id(),
        NEXT_PREVIEW.fetch_add(1, Ordering::Relaxed)
    ));
    fs::DirBuilder::new().mode(0o700).create(&scratch).ok()?;
    let scratch = Scratch(scratch);
    let is_svg = path
        .extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("svg"));
    let output = if is_svg {
        scratch
            .0
            .join(format!("{}.png", path.file_name()?.to_str()?))
    } else {
        scratch.0.join("thumbnail.png")
    };
    let mut command = if is_svg {
        let mut command = Command::new("/usr/bin/qlmanage");
        command
            .args(["-t", "-s", "64", "-o"])
            .arg(&scratch.0)
            .arg(&path);
        command
    } else {
        let mut command = Command::new("/usr/bin/sips");
        command
            .args(["-s", "format", "png", "-Z", "64"])
            .arg(&path)
            .arg("--out")
            .arg(&output);
        command
    };
    let mut child = command
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let deadline = Instant::now() + Duration::from_secs(5);
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(10)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    }?;
    if !status.success() || fs::metadata(&output).ok()?.len() > 1024 * 1024 {
        return None;
    }
    let bytes = fs::read(output).ok()?;
    // Keep webview decoding small even if a thumbnail provider ignores the requested size.
    let image = image::load_from_memory(&bytes)
        .ok()?
        .thumbnail(FILE_VISUAL_PIXELS, FILE_VISUAL_PIXELS);
    let mut png = std::io::Cursor::new(Vec::new());
    image.write_to(&mut png, image::ImageFormat::Png).ok()?;
    Some(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(png.into_inner())
    ))
}

#[tauri::command]
pub async fn file_search_thumbnail(
    webview: tauri::Webview,
    path: String,
) -> Result<Option<String>, String> {
    if webview.label() != "main-content" {
        return Err("Image previews are only available in the main workspace.".into());
    }
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || image_thumbnail(Path::new(&path)))
            .await
            .map_err(|error| format!("Image preview failed: {error}"))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Ok(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_previews_supported_image_extensions() {
        assert!(is_preview_image(Path::new("/tmp/Photo.HEIC")));
        assert!(is_preview_image(Path::new("/tmp/icon.svg")));
        assert!(!is_preview_image(Path::new("/tmp/run.sh")));
        assert!(!is_preview_image(Path::new("/tmp/photo.png.exe")));
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn produces_small_native_thumbnails_and_handles_invalid_images() {
        let path =
            std::env::temp_dir().join(format!("station-preview-test-{}.png", std::process::id()));
        image::RgbaImage::new(300, 150).save(&path).unwrap();
        let preview = image_thumbnail(&path).expect("macOS sips should create a PNG thumbnail");
        let bytes = STANDARD
            .decode(preview.strip_prefix("data:image/png;base64,").unwrap())
            .unwrap();
        let decoded = image::load_from_memory(&bytes).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (64, 32));
        std::fs::write(&path, "invalid image").unwrap();
        assert!(image_thumbnail(&path).is_none());
        std::fs::remove_file(path).unwrap();
        assert!(image_thumbnail(Path::new("relative.png")).is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn finder_icons_are_native_pngs_bounded_for_compact_retina_display() {
        let directory =
            std::env::temp_dir().join(format!("station-system-icons-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        for name in [
            "notes.txt",
            "design.psd",
            "unknown.unregistered-station-type",
        ] {
            let path = directory.join(name);
            std::fs::write(&path, "fixture").unwrap();
            let icon = native_file_icon(&path)
                .expect("NSWorkspace should provide the associated or generic system icon");
            let bytes = STANDARD
                .decode(icon.strip_prefix("data:image/png;base64,").unwrap())
                .unwrap();
            let image = image::load_from_memory(&bytes).unwrap();
            assert!(image.width() > 0 && image.width() <= FILE_VISUAL_PIXELS);
            assert!(image.height() > 0 && image.height() <= FILE_VISUAL_PIXELS);
        }
        // A type already seen in one directory can be painted from the same cache entry elsewhere.
        let first = directory.join("notes.txt");
        let second = directory.join("other.txt");
        std::fs::write(&second, "another file").unwrap();
        assert_eq!(
            file_icon_key(&first, &std::fs::metadata(&first).unwrap()),
            "type:txt"
        );
        assert_eq!(
            file_icon_key(&second, &std::fs::metadata(&second).unwrap()),
            "type:txt"
        );
        let cached_at = icon_cache().lock().unwrap()["type:txt"].at;
        assert_eq!(native_file_icon(&first), native_file_icon(&second));
        assert_eq!(icon_cache().lock().unwrap()["type:txt"].at, cached_at);
        let other_directory = directory.join("ordinary-folder");
        std::fs::create_dir(&other_directory).unwrap();
        assert_eq!(
            file_icon_key(&directory, &std::fs::metadata(&directory).unwrap()),
            "folder"
        );
        assert_eq!(
            file_icon_key(
                &other_directory,
                &std::fs::metadata(&other_directory).unwrap()
            ),
            "folder"
        );
        assert!(native_file_icon(&directory).is_some());
        assert!(native_file_icon(Path::new("relative.txt")).is_none());
        assert!(native_file_icon(&directory.join("missing.txt")).is_none());
        std::fs::remove_dir_all(directory).unwrap();
    }
}
