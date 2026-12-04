use base64::{engine::general_purpose::STANDARD, Engine as _};
use std::path::Path;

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
            .args(["-t", "-s", "160", "-o"])
            .arg(&scratch.0)
            .arg(&path);
        command
    } else {
        let mut command = Command::new("/usr/bin/sips");
        command
            .args(["-s", "format", "png", "-Z", "160"])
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
    let image = image::load_from_memory(&bytes).ok()?.thumbnail(160, 160);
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
        assert_eq!((decoded.width(), decoded.height()), (160, 80));
        std::fs::write(&path, "invalid image").unwrap();
        assert!(image_thumbnail(&path).is_none());
        std::fs::remove_file(path).unwrap();
        assert!(image_thumbnail(Path::new("relative.png")).is_none());
    }
}
