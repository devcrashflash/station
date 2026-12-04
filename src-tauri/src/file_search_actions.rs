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

#[cfg(target_os = "macos")]
fn copy_to_pasteboard(path: &Path, pasteboard: &objc2_app_kit::NSPasteboard) -> Result<(), String> {
    use objc2::{rc::Retained, runtime::ProtocolObject};
    use objc2_app_kit::NSPasteboardWriting;
    use objc2_foundation::{NSArray, NSString, NSURL};
    let path = path.to_str().ok_or("The item path is not valid UTF-8.")?;
    let url = NSURL::fileURLWithPath(&NSString::from_str(path));
    let writer: Retained<ProtocolObject<dyn NSPasteboardWriting>> =
        ProtocolObject::from_retained(url);
    pasteboard.clearContents();
    if pasteboard.writeObjects(&NSArray::from_retained_slice(&[writer])) {
        Ok(())
    } else {
        Err("macOS could not copy this item. Try again.".into())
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
    path: String,
) -> Result<(), String> {
    if webview.label() != "main-content" {
        return Err("File actions are only available in the main workspace.".into());
    }
    #[cfg(target_os = "macos")]
    {
        let path = tauri::async_runtime::spawn_blocking(move || item_path(&path))
            .await
            .map_err(|error| error.to_string())??;
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        app.run_on_main_thread(move || {
            let result = objc2::rc::autoreleasepool(|_| {
                copy_to_pasteboard(&path, &objc2_app_kit::NSPasteboard::generalPasteboard())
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
        let _ = (app, path);
        Err("Copying files requires macOS.".into())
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
    #[ignore = "requires the macOS pasteboard service outside the sandbox"]
    fn copies_a_file_url_to_an_isolated_pasteboard() {
        let fixture = Fixture::new();
        let path = fixture.0.join("über #50% 'file'.txt");
        std::fs::write(&path, "fixture").unwrap();
        let pasteboard = objc2_app_kit::NSPasteboard::pasteboardWithUniqueName();
        copy_to_pasteboard(&path, &pasteboard).unwrap();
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
