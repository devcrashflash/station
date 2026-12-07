use std::path::{Path, PathBuf};

// Resolve the parent, but preserve a final symlink: Copy/Trash must act on the
// selected item itself, never a link's destination.
fn item_path(input: &str) -> Result<PathBuf, String> {
    let path = Path::new(input);
    if !path.is_absolute() || input.contains('\0') {
        return Err("Choose an absolute local file or directory path.".into());
    }
    let name = path
        .file_name()
        .ok_or("Choose a file or directory, not the filesystem root.")?;
    let parent = path
        .parent()
        .ok_or("This item has no parent directory.")?
        .canonicalize()
        .map_err(|error| format!("Cannot access this item's directory: {error}"))?;
    let path = parent.join(name);
    let metadata = std::fs::symlink_metadata(&path)
        .map_err(|error| format!("Cannot access this item: {error}. It may have moved."))?;
    if !metadata.is_file() && !metadata.is_dir() && !metadata.file_type().is_symlink() {
        return Err("Choose a regular file or directory.".into());
    }
    Ok(path)
}

// Validate the whole group before changing the clipboard or starting a drag.
// Preserve order and final symlinks, and never write an empty clipboard payload.
pub(crate) fn item_paths(paths: Vec<String>) -> Result<Vec<PathBuf>, String> {
    if paths.is_empty() {
        return Err("Choose at least one local file or directory.".into());
    }
    let mut resolved = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for input in paths {
        let path = item_path(&input)?;
        if seen.insert(path.clone()) {
            resolved.push(path);
        }
    }
    Ok(resolved)
}

#[cfg(target_os = "macos")]
fn copy_to_pasteboard(
    paths: &[PathBuf],
    pasteboard: &objc2_app_kit::NSPasteboard,
) -> Result<(), String> {
    use objc2::{rc::Retained, runtime::ProtocolObject};
    use objc2_app_kit::NSPasteboardWriting;
    use objc2_foundation::{NSArray, NSString, NSURL};
    if paths.is_empty() {
        return Err("Choose at least one local file or directory.".into());
    }
    let writers: Vec<Retained<ProtocolObject<dyn NSPasteboardWriting>>> = paths
        .iter()
        .map(|path| {
            let path = path.to_str().ok_or("The item path is not valid UTF-8.")?;
            let url = NSURL::fileURLWithPath(&NSString::from_str(path));
            Ok(ProtocolObject::from_retained(url))
        })
        .collect::<Result<_, String>>()?;
    pasteboard.clearContents();
    if pasteboard.writeObjects(&NSArray::from_retained_slice(&writers)) {
        Ok(())
    } else {
        Err("macOS could not copy these items. Try again.".into())
    }
}

#[cfg(target_os = "macos")]
fn move_to_trash(path: &Path) -> Result<Option<PathBuf>, String> {
    use objc2_foundation::{NSFileManager, NSString, NSURL};
    objc2::rc::autoreleasepool(|_| {
        let path = path.to_str().ok_or("The item path is not valid UTF-8.")?;
        let url = NSURL::fileURLWithPath(&NSString::from_str(path));
        let mut destination = None;
        NSFileManager::defaultManager()
            .trashItemAtURL_resultingItemURL_error(&url, Some(&mut destination))
            .map_err(|error| {
                format!(
                    "Could not move this item to Trash: {}. Check its permissions.",
                    error.localizedDescription()
                )
            })?;
        Ok(destination
            .and_then(|url| url.path())
            .map(|path| PathBuf::from(path.to_string())))
    })
}

#[tauri::command]
pub async fn copy_search_item(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    path: Option<String>,
    paths: Option<Vec<String>>,
) -> Result<(), String> {
    if webview.label() != "main-content" {
        return Err("File actions are only available in the main workspace.".into());
    }
    #[cfg(target_os = "macos")]
    {
        let paths = tauri::async_runtime::spawn_blocking(move || {
            item_paths(paths.unwrap_or_else(|| path.into_iter().collect()))
        })
        .await
        .map_err(|error| error.to_string())??;
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        app.run_on_main_thread(move || {
            let result = objc2::rc::autoreleasepool(|_| {
                copy_to_pasteboard(&paths, &objc2_app_kit::NSPasteboard::generalPasteboard())
            });
            let _ = sender.send(result);
        })
        .map_err(|error| error.to_string())?;
        tauri::async_runtime::spawn_blocking(move || {
            receiver.recv().map_err(|error| error.to_string())?
        })
        .await
        .map_err(|error| error.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, path, paths);
        Err("Copying files requires macOS.".into())
    }
}

#[cfg(target_os = "macos")]
fn rename_item(input: &str, name: &str) -> Result<String, String> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    if name.trim().is_empty()
        || name == "."
        || name == ".."
        || name.contains('/')
        || name.chars().any(char::is_control)
    {
        return Err("Enter a filename without slashes or control characters.".into());
    }
    let source = item_path(input)?;
    if std::fs::symlink_metadata(&source)
        .map_err(|error| error.to_string())?
        .is_dir()
    {
        return Err("Choose a file to rename.".into());
    }
    let target = source
        .parent()
        .ok_or("The file has no parent directory.")?
        .join(name);
    if source == target {
        return Ok(target.to_string_lossy().into_owned());
    }
    let old = CString::new(source.as_os_str().as_bytes()).map_err(|error| error.to_string())?;
    let new = CString::new(target.as_os_str().as_bytes()).map_err(|error| error.to_string())?;
    unsafe extern "C" {
        fn renamex_np(
            from: *const std::ffi::c_char,
            to: *const std::ffi::c_char,
            flags: u32,
        ) -> i32;
    }
    // RENAME_EXCL makes the existence check and rename atomic. Never replace
    // another item, including one created after the request started.
    if unsafe { renamex_np(old.as_ptr(), new.as_ptr(), 0x00000004) } != 0 {
        let error = std::io::Error::last_os_error();
        return Err(if error.kind() == std::io::ErrorKind::AlreadyExists {
            "A file or folder with that name already exists.".into()
        } else {
            format!("Could not rename this file: {error}")
        });
    }
    Ok(target.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn rename_search_item(
    webview: tauri::Webview,
    path: String,
    name: String,
) -> Result<String, String> {
    if webview.label() != "main-content" {
        return Err("File actions are only available in the main workspace.".into());
    }
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || rename_item(&path, &name))
            .await
            .map_err(|error| error.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (path, name);
        Err("Renaming files requires macOS.".into())
    }
}

#[tauri::command]
pub async fn trash_search_item(webview: tauri::Webview, path: String) -> Result<(), String> {
    if webview.label() != "main-content" {
        return Err("File actions are only available in the main workspace.".into());
    }
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || {
            move_to_trash(&item_path(&path)?)?;
            Ok(())
        })
        .await
        .map_err(|error| error.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        Err("Moving files to Trash requires macOS.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "station-item-actions-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            std::fs::create_dir(&path).unwrap();
            Self(path.canonicalize().unwrap())
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    #[test]
    fn validates_files_directories_and_unusual_names_without_following_final_links() {
        let fixture = Fixture::new();
        let file = fixture.0.join("Résumé & 100% 'file'.txt");
        std::fs::write(&file, "fixture").unwrap();
        assert_eq!(item_path(file.to_str().unwrap()).unwrap(), file);
        assert_eq!(item_path(fixture.0.to_str().unwrap()).unwrap(), fixture.0);
        assert!(item_path("relative.txt").is_err());
        assert!(item_path("/").is_err());
        assert!(item_path(fixture.0.join("missing").to_str().unwrap()).is_err());
        #[cfg(unix)]
        {
            let link = fixture.0.join("link");
            std::os::unix::fs::symlink(&file, &link).unwrap();
            assert_eq!(item_path(link.to_str().unwrap()).unwrap(), link);
            std::fs::remove_file(file).unwrap();
            assert_eq!(item_path(link.to_str().unwrap()).unwrap(), link);
        }
    }
    #[cfg(target_os = "macos")]
    #[test]
    fn renames_files_without_overwriting_and_preserves_final_symlinks() {
        let fixture = Fixture::new();
        let old = fixture.0.join("original.txt");
        std::fs::write(&old, "source").unwrap();
        let path = rename_item(old.to_str().unwrap(), "Renamed ü.txt").unwrap();
        assert!(!old.exists());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "source");
        let collision = fixture.0.join("exists.txt");
        std::fs::write(&collision, "keep").unwrap();
        assert!(rename_item(&path, "exists.txt")
            .unwrap_err()
            .contains("already exists"));
        assert_eq!(std::fs::read_to_string(&collision).unwrap(), "keep");
        assert!(std::path::Path::new(&path).exists());
        for name in ["", "  ", ".", "..", "../escape", "a/b", "bad\0name"] {
            assert!(rename_item(&path, name).is_err());
        }
        let path = rename_item(&path, "renamed ü.txt").unwrap();
        assert!(std::path::Path::new(&path).exists());
        let link = fixture.0.join("link");
        std::os::unix::fs::symlink(&path, &link).unwrap();
        let renamed_link = rename_item(link.to_str().unwrap(), "new link").unwrap();
        assert!(std::fs::symlink_metadata(renamed_link)
            .unwrap()
            .file_type()
            .is_symlink());
        assert!(std::path::Path::new(&path).exists());
    }

    #[test]
    fn validates_entire_selection_and_deduplicates_without_reordering() {
        let fixture = Fixture::new();
        let a = fixture.0.join("a.mov");
        let b = fixture.0.join("b.txt");
        std::fs::write(&a, "fixture").unwrap();
        std::fs::write(&b, "fixture").unwrap();
        let input = |path: &Path| path.to_str().unwrap().to_owned();
        assert_eq!(
            item_paths(vec![input(&b), input(&a), input(&b)]).unwrap(),
            vec![b.clone(), a.clone()]
        );
        assert!(item_paths(vec![]).is_err());
        assert!(item_paths(vec![input(&a), input(&fixture.0.join("missing"))]).is_err());
        assert!(item_paths(vec![input(&a), "relative".into()]).is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires the macOS pasteboard service outside the sandbox"]
    fn copies_multiple_file_urls_to_an_isolated_pasteboard() {
        let fixture = Fixture::new();
        let paths: Vec<_> = ["a.mov", "über #50% 'file'.txt", "c.pdf", "d.png", "e.txt"]
            .iter()
            .map(|name| {
                let path = fixture.0.join(name);
                std::fs::write(&path, "fixture").unwrap();
                path
            })
            .collect();
        let pasteboard = objc2_app_kit::NSPasteboard::pasteboardWithUniqueName();
        copy_to_pasteboard(&paths, &pasteboard).unwrap();
        let items = pasteboard.pasteboardItems().unwrap();
        assert_eq!(items.len(), paths.len());
        use std::os::unix::fs::MetadataExt;
        for (item, path) in items.iter().zip(&paths) {
            let encoded = item
                .stringForType(unsafe { objc2_app_kit::NSPasteboardTypeFileURL })
                .unwrap();
            let decoded = objc2_foundation::NSURL::URLWithString(&encoded).unwrap();
            assert_eq!(
                std::fs::metadata(decoded.path().unwrap().to_string())
                    .unwrap()
                    .ino(),
                path.metadata().unwrap().ino()
            );
        }
        // Rejecting an empty group must leave the existing payload intact.
        assert!(copy_to_pasteboard(&[], &pasteboard).is_err());
        assert_eq!(pasteboard.pasteboardItems().unwrap().len(), paths.len());
        pasteboard.clearContents();
    }

    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires the macOS pasteboard service outside the sandbox"]
    fn copies_a_file_url_to_an_isolated_pasteboard() {
        let fixture = Fixture::new();
        let path = fixture.0.join("über #50% 'file'.txt");
        std::fs::write(&path, "fixture").unwrap();
        let pasteboard = objc2_app_kit::NSPasteboard::pasteboardWithUniqueName();
        copy_to_pasteboard(std::slice::from_ref(&path), &pasteboard).unwrap();
        let encoded = pasteboard
            .stringForType(unsafe { objc2_app_kit::NSPasteboardTypeFileURL })
            .unwrap();
        let decoded = objc2_foundation::NSURL::URLWithString(&encoded).unwrap();
        use std::os::unix::fs::MetadataExt;
        assert_eq!(
            std::fs::metadata(decoded.path().unwrap().to_string())
                .unwrap()
                .ino(),
            path.metadata().unwrap().ino()
        );
        pasteboard.clearContents();
    }
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires macOS Trash access outside the sandbox; moves only its own temporary fixtures"]
    fn trashes_temporary_files_and_directories_then_restores_them() {
        let fixture = Fixture::new();
        for name in ["file.txt", "folder"] {
            let path = fixture.0.join(name);
            if name == "folder" {
                std::fs::create_dir(&path).unwrap();
                std::fs::write(path.join("child.txt"), "fixture").unwrap();
            } else {
                std::fs::write(&path, "fixture").unwrap();
            }
            let destination = move_to_trash(&path)
                .unwrap()
                .expect("Trash should return a destination for this fixture");
            assert!(!path.exists());
            std::fs::rename(destination, &path).unwrap();
            assert!(path.exists());
        }
    }
}
