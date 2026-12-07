use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const RESULT_LIMIT: usize = 200;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewShortcut {
    pub key_code: u16,
    pub control: bool,
    pub alt: bool,
    pub shift: bool,
    pub meta: bool,
}

impl Default for PreviewShortcut {
    fn default() -> Self {
        Self {
            key_code: 49,
            control: false,
            alt: false,
            shift: false,
            meta: false,
        }
    }
}

#[tauri::command]
pub fn open_search_file(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    path: String,
) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    if webview.label() != "main-content" {
        return Err("File Search actions are only available in the main workspace.".into());
    }
    let path = std::path::Path::new(&path);
    if !path.is_absolute() {
        return Err("Choose an absolute local file path.".into());
    }
    let path = path
        .canonicalize()
        .map_err(|error| format!("Cannot access this item: {error}"))?;
    let path = path.to_str().ok_or("The file path is not valid UTF-8.")?;
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|error| format!("Could not open this item: {error}"))
}

#[cfg(any(target_os = "macos", test))]
fn validate_search_file_path(path: &str) -> Result<PathBuf, String> {
    let path = std::path::Path::new(path);
    if !path.is_absolute() {
        return Err("Choose an absolute local file path.".into());
    }
    let path = path
        .canonicalize()
        .map_err(|error| format!("Cannot access this item: {error}"))?;
    if !path.is_file() {
        return Err("Choose a local file.".into());
    }
    Ok(path)
}

#[tauri::command]
pub async fn preview_search_file(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    path: String,
    paths: Option<Vec<String>>,
    update_only: Option<bool>,
    shortcut: Option<PreviewShortcut>,
) -> Result<(), String> {
    if webview.label() != "main-content" {
        return Err("File Search actions are only available in the main workspace.".into());
    }
    #[cfg(target_os = "macos")]
    {
        let (paths, index) = tauri::async_runtime::spawn_blocking(move || {
            validate_search_file_path(&path)?;
            let selected = PathBuf::from(&path);
            // Validate the selected item strictly; omit neighbors that disappeared.
            let mut items: Vec<PathBuf> = paths
                .unwrap_or_else(|| vec![path])
                .iter()
                .filter_map(|path| {
                    validate_search_file_path(path)
                        .ok()
                        .map(|_| PathBuf::from(path))
                })
                .collect();
            if !items.contains(&selected) {
                items.push(selected.clone());
            }
            let index = items.iter().position(|path| path == &selected).unwrap_or(0);
            Ok::<_, String>((items, index))
        })
        .await
        .map_err(|error| error.to_string())??;
        let window = webview.window();
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        let app_handle = app.clone();
        app.run_on_main_thread(move || {
            let result = (|| {
                let pointer = window.ns_window().map_err(|error| error.to_string())?;
                // Tauri supplies this live NSWindow; the closure is dispatched
                // to AppKit's main thread and keeps the owning window handle.
                let window = unsafe { pointer.cast::<objc2_app_kit::NSWindow>().as_ref() }
                    .ok_or("The workspace window is unavailable.")?;
                crate::native_file_preview::show(
                    window,
                    &paths,
                    index,
                    app_handle,
                    update_only.unwrap_or(false),
                    shortcut.unwrap_or_default(),
                )
            })();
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
        let _ = (app, path, paths, update_only, shortcut);
        Err("Quick Look requires macOS.".into())
    }
}

#[tauri::command]
pub async fn close_search_preview(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    release: Option<bool>,
) -> Result<(), String> {
    if webview.label() != "main-content" {
        return Err("File Search actions are only available in the main workspace.".into());
    }
    #[cfg(target_os = "macos")]
    {
        let window = webview.window();
        app.run_on_main_thread(move || {
            if let Ok(pointer) = window.ns_window() {
                if let Some(window) = unsafe { pointer.cast::<objc2_app_kit::NSWindow>().as_ref() }
                {
                    let _ = crate::native_file_preview::close(window, release.unwrap_or(false));
                }
            }
        })
        .map_err(|error| error.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, release);
        Ok(())
    }
}

#[tauri::command]
pub async fn drag_search_file(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    path: String,
    paths: Option<Vec<String>>,
) -> Result<bool, String> {
    if webview.label() != "main-content" {
        return Err("File Search actions are only available in the main workspace.".into());
    }
    #[cfg(target_os = "macos")]
    {
        use tauri::Emitter;
        let paths = tauri::async_runtime::spawn_blocking(move || {
            crate::file_search_actions::item_paths(paths.unwrap_or_else(|| vec![path]))
        })
        .await
        .map_err(|error| error.to_string())??;
        let window = webview.window();
        let (sender, receiver) = std::sync::mpsc::sync_channel(1);
        app.run_on_main_thread(move || {
            let result = (|| {
                let pointer = window.ns_window().map_err(|error| error.to_string())?;
                // Tauri supplies a live NSWindow; all AppKit work runs on its
                // main thread while the owning window handle remains alive.
                let window = unsafe { pointer.cast::<objc2_app_kit::NSWindow>().as_ref() }
                    .ok_or("The workspace window is unavailable.")?;
                crate::native_file_drag::start(window, &paths, move || {
                    let _ = webview.emit_to(webview.label(), "file-search-drag-ended", ());
                })
            })();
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
        Err("File dragging requires macOS.".into())
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchEntry {
    name: String,
    path: String,
    is_directory: bool,
    is_hidden: bool,
    icon_key: String,
    created_at: Option<i64>,
    modified_at: Option<i64>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchResult {
    results: Vec<FileSearchEntry>,
    truncated: bool,
    scanned_count: usize,
    skipped_count: usize,
    cancelled: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchDirectory {
    path: String,
    parent: Option<String>,
    home: String,
    entries: Vec<FileSearchEntry>,
}

fn resolve_directory(directory: Option<&str>) -> Result<std::path::PathBuf, String> {
    let home = std::env::var("HOME").map_err(|_| "Could not locate your home directory.")?;
    let documents = format!("{home}/Documents");
    let input = directory.unwrap_or(&documents);
    let path = if input == "~" {
        std::path::PathBuf::from(&home)
    } else if let Some(relative) = input.strip_prefix("~/") {
        std::path::Path::new(&home).join(relative)
    } else {
        std::path::PathBuf::from(input)
    };
    if !path.is_absolute() {
        return Err("Enter an absolute directory path or a path starting with ~/ .".into());
    }
    let path = path
        .canonicalize()
        .map_err(|error| format!("Cannot access this directory: {error}"))?;
    if !path.is_dir() {
        return Err("This path is not a directory.".into());
    }
    Ok(path)
}

fn read_directory(directory: Option<&str>) -> Result<SearchDirectory, String> {
    let path = resolve_directory(directory)?;
    let listing = std::fs::read_dir(&path)
        .map_err(|error| format!("Cannot read this directory: {error}. Check its permissions."))?;
    let mut entries = Vec::new();
    for entry in listing {
        let entry = entry.map_err(|error| format!("Could not read directory entry: {error}"))?;
        let candidate = entry.path();
        let Some(full_path) = candidate.to_str() else {
            continue;
        };
        let metadata = std::fs::symlink_metadata(&candidate).ok();
        // Ordinary entries need only one stat. Follow symlinks for browsing and
        // Finder hidden flags, while keeping their own timestamps and icon key.
        let target_metadata = metadata
            .as_ref()
            .filter(|metadata| metadata.file_type().is_symlink())
            .and_then(|_| candidate.metadata().ok());
        let visible_metadata = target_metadata.as_ref().or(metadata.as_ref());
        let name = entry.file_name().to_string_lossy().into_owned();
        entries.push(FileSearchEntry {
            is_hidden: name.starts_with('.')
                || visible_metadata.is_some_and(|metadata| entry_is_hidden(&name, metadata)),
            name,
            path: full_path.into(),
            is_directory: visible_metadata.is_some_and(|metadata| metadata.is_dir()),
            icon_key: metadata
                .as_ref()
                .map(|metadata| crate::file_previews::file_icon_key(&candidate, metadata))
                .unwrap_or_default(),
            created_at: metadata
                .as_ref()
                .and_then(|metadata| metadata.created().ok())
                .and_then(system_time_millis),
            modified_at: metadata
                .as_ref()
                .and_then(|metadata| metadata.modified().ok())
                .and_then(system_time_millis),
        });
    }
    entries.sort_by_cached_key(|entry| {
        (
            !entry.is_directory,
            entry.name.to_lowercase(),
            entry.path.clone(),
        )
    });
    Ok(SearchDirectory {
        path: path.to_string_lossy().into_owned(),
        parent: path.parent().map(|p| p.to_string_lossy().into_owned()),
        home: std::env::var("HOME").map_err(|_| "Could not locate your home directory.")?,
        entries,
    })
}

#[tauri::command]
pub async fn list_search_directory(directory: Option<String>) -> Result<SearchDirectory, String> {
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || read_directory(directory.as_deref()))
            .await
            .map_err(|error| format!("Directory navigation failed: {error}"))?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = directory;
        Err("File Search requires the macOS desktop app.".into())
    }
}

fn describe_directories(paths: Vec<String>) -> Result<Vec<FileSearchEntry>, String> {
    if paths.len() > 128 {
        return Err("Add at most 128 directory shortcuts at a time.".into());
    }
    let mut seen = HashSet::new();
    let mut entries = Vec::new();
    for input in paths {
        let Ok(path) = resolve_directory(Some(&input)) else {
            continue;
        };
        let Some(full_path) = path.to_str() else {
            continue;
        };
        if !seen.insert(full_path.to_owned()) {
            continue;
        }
        let Ok(metadata) = path.metadata() else {
            continue;
        };
        entries.push(FileSearchEntry {
            name: path
                .file_name()
                .unwrap_or(path.as_os_str())
                .to_string_lossy()
                .into_owned(),
            path: full_path.into(),
            is_directory: true,
            is_hidden: false,
            icon_key: crate::file_previews::file_icon_key(&path, &metadata),
            created_at: metadata.created().ok().and_then(system_time_millis),
            modified_at: metadata.modified().ok().and_then(system_time_millis),
        });
    }
    Ok(entries)
}

#[tauri::command]
pub async fn describe_search_directories(
    webview: tauri::Webview,
    paths: Vec<String>,
) -> Result<Vec<FileSearchEntry>, String> {
    if webview.label() != "main-content" {
        return Err("Directory shortcuts are only available in the main workspace.".into());
    }
    #[cfg(target_os = "macos")]
    {
        tauri::async_runtime::spawn_blocking(move || describe_directories(paths))
            .await
            .map_err(|error| error.to_string())?
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = paths;
        Err("Directory shortcuts require macOS.".into())
    }
}

fn normalize_exclusions(exclusions: Option<Vec<String>>) -> Result<Vec<String>, String> {
    let entries = exclusions.unwrap_or_else(|| vec!["vendor".into(), "node_modules".into()]);
    let mut normalized = Vec::new();
    for entry in entries {
        let entry = entry.trim();
        if entry.is_empty() {
            continue;
        }
        if entry.contains('\0') || (entry.contains('/') && !entry.starts_with('/')) {
            return Err("Use a directory name or an absolute path for each exclusion.".into());
        }
        let entry = if entry.starts_with('/') {
            let path = std::path::Path::new(entry);
            let path = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
            path.to_string_lossy().trim_end_matches('/').to_string()
        } else {
            entry.to_string()
        };
        // An excluded root directory means exclude everything.
        let entry = if entry.is_empty() {
            "/".to_string()
        } else {
            entry
        };
        if !normalized.contains(&entry) {
            normalized.push(entry);
        }
    }
    Ok(normalized)
}

fn path_is_excluded(path: &std::path::Path, is_directory: bool, exclusions: &[String]) -> bool {
    let directories = if is_directory {
        Some(path)
    } else {
        path.parent()
    };
    directories.is_some_and(|directory| {
        directory.ancestors().any(|ancestor| {
            exclusions.iter().any(|excluded| {
                if excluded.starts_with('/') {
                    ancestor == std::path::Path::new(excluded)
                } else {
                    ancestor
                        .file_name()
                        .is_some_and(|name| name == excluded.as_str())
                }
            })
        })
    })
}

#[derive(Deserialize)]
struct FileTypeDefinition {
    id: String,
    extensions: Vec<String>,
    #[serde(default)]
    includes: Vec<String>,
}

fn file_types() -> &'static [FileTypeDefinition] {
    static TYPES: OnceLock<Vec<FileTypeDefinition>> = OnceLock::new();
    TYPES.get_or_init(|| {
        serde_json::from_str(include_str!(
            "../../src/features/file-search/fileTypes.json"
        ))
        .expect("the bundled file type catalog must be valid")
    })
}

fn file_type_extensions(id: &str) -> Result<Option<HashSet<String>>, String> {
    if id == "all" {
        return Ok(None);
    }
    fn collect(
        id: &str,
        active: &mut HashSet<String>,
        extensions: &mut HashSet<String>,
    ) -> Result<(), String> {
        if !active.insert(id.into()) {
            return Err("The file type catalog contains a cycle.".into());
        }
        let definition = file_types()
            .iter()
            .find(|definition| definition.id == id)
            .ok_or("Choose a supported file type.")?;
        extensions.extend(definition.extensions.iter().cloned());
        for child in &definition.includes {
            collect(child, active, extensions)?;
        }
        active.remove(id);
        Ok(())
    }
    let mut extensions = HashSet::new();
    collect(id, &mut HashSet::new(), &mut extensions)?;
    if extensions.is_empty() {
        return Err("This file type has no supported formats.".into());
    }
    Ok(Some(extensions))
}

fn selected_type_extensions(ids: &[String]) -> Result<Option<HashSet<String>>, String> {
    if ids.len() > file_types().len() {
        return Err("Choose supported file types.".into());
    }
    let mut extensions = HashSet::new();
    for id in ids {
        // Validate every selection, including when All file types is present.
        if let Some(matches) = file_type_extensions(id)? {
            extensions.extend(matches);
        }
    }
    if ids.is_empty() || ids.iter().any(|id| id == "all") {
        Ok(None)
    } else {
        Ok(Some(extensions))
    }
}

#[derive(Default)]
struct SearchJobs {
    active: HashMap<String, Arc<AtomicBool>>,
    canceled_before_start: VecDeque<String>,
}

#[derive(Default)]
pub struct FileSearchState {
    jobs: Mutex<SearchJobs>,
}

impl FileSearchState {
    fn begin(&self, id: &str) -> Result<Arc<AtomicBool>, String> {
        let mut jobs = self
            .jobs
            .lock()
            .map_err(|_| "Could not start file search.")?;
        let canceled = jobs
            .canceled_before_start
            .iter()
            .position(|candidate| candidate == id)
            .is_some_and(|index| jobs.canceled_before_start.remove(index).is_some());
        let token = Arc::new(AtomicBool::new(canceled));
        if let Some(old) = jobs.active.insert(id.into(), token.clone()) {
            old.store(true, Ordering::Relaxed);
        }
        Ok(token)
    }
    fn cancel(&self, id: &str) -> Result<(), String> {
        let mut jobs = self
            .jobs
            .lock()
            .map_err(|_| "Could not cancel file search.")?;
        if let Some(token) = jobs.active.get(id) {
            token.store(true, Ordering::Relaxed);
        } else {
            jobs.canceled_before_start.push_back(id.into());
            if jobs.canceled_before_start.len() > 64 {
                jobs.canceled_before_start.pop_front();
            }
        }
        Ok(())
    }
    fn finish(&self, id: &str) {
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.active.remove(id);
        }
    }
}

struct SearchOptions {
    directory: PathBuf,
    query: String,
    recursive: bool,
    exclusions: Vec<String>,
    extensions: Option<HashSet<String>>,
    show_hidden: bool,
    date_after: Option<i64>,
    date_before: Option<i64>,
    date_field: String,
}

fn entry_is_hidden(name: &str, metadata: &std::fs::Metadata) -> bool {
    if name.starts_with('.') {
        return true;
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        return metadata.st_flags() & 0x00008000 != 0;
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = metadata;
        false
    }
}

fn system_time_millis(time: SystemTime) -> Option<i64> {
    match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => i64::try_from(duration.as_millis()).ok(),
        Err(error) => i64::try_from(error.duration().as_millis())
            .ok()?
            .checked_neg(),
    }
}

fn date_matches(metadata: &std::fs::Metadata, options: &SearchOptions) -> bool {
    if options.date_after.is_none() && options.date_before.is_none() {
        return true;
    }
    let time = if options.date_field == "created" {
        metadata.created()
    } else {
        metadata.modified()
    };
    let Some(time) = time.ok().and_then(system_time_millis) else {
        return false;
    };
    options.date_after.is_none_or(|start| time >= start)
        && options.date_before.is_none_or(|end| time < end)
}

fn sorted_snapshot(result: &FileSearchResult) -> FileSearchResult {
    let mut snapshot = result.clone();
    snapshot.results.sort_by(|left, right| {
        left.name
            .to_lowercase()
            .cmp(&right.name.to_lowercase())
            .then(left.path.cmp(&right.path))
    });
    snapshot
}

fn scan_files(
    options: SearchOptions,
    canceled: &AtomicBool,
    mut progress: impl FnMut(&FileSearchResult) -> bool,
) -> Result<FileSearchResult, String> {
    if options.date_field != "modified" && options.date_field != "created" {
        return Err("Choose Date modified or Date created.".into());
    }
    if matches!((options.date_after, options.date_before), (Some(start), Some(end)) if start >= end)
    {
        return Err("The start date must be before the end of the selected date range.".into());
    }
    let mut result = FileSearchResult::default();
    if canceled.load(Ordering::Relaxed) {
        result.cancelled = true;
        return Ok(result);
    }
    if path_is_excluded(&options.directory, true, &options.exclusions) {
        return Ok(result);
    }
    let root = std::fs::read_dir(&options.directory)
        .map_err(|error| format!("Cannot read this directory: {error}. Check its permissions."))?;
    // Iterators keep memory bounded and inspect a directory before descending into it.
    let mut directories = vec![root];
    let query = options.query.trim().to_lowercase();
    let wildcard = if query.contains('*') {
        let pattern = query
            .split('*')
            .map(globset::escape)
            .collect::<Vec<_>>()
            .join("*");
        Some(
            globset::Glob::new(&pattern)
                .map_err(|error| format!("Invalid search pattern: {error}"))?
                .compile_matcher(),
        )
    } else {
        None
    };
    let mut last_update = Instant::now();
    let mut published_results = 0;
    while !directories.is_empty() {
        if canceled.load(Ordering::Relaxed) {
            result.cancelled = true;
            break;
        }
        if last_update.elapsed() >= Duration::from_millis(100)
            || result.results.len() > published_results
                && (published_results == 0 || result.results.len() - published_results >= 25)
        {
            if !progress(&sorted_snapshot(&result)) {
                result.cancelled = true;
                break;
            }
            published_results = result.results.len();
            last_update = Instant::now();
        }
        if canceled.load(Ordering::Relaxed) {
            result.cancelled = true;
            break;
        }
        let Some(entry) = directories.last_mut().unwrap().next() else {
            directories.pop();
            continue;
        };
        result.scanned_count += 1;
        let Ok(entry) = entry else {
            result.skipped_count += 1;
            continue;
        };
        let path = entry.path();
        let Ok(metadata) = std::fs::symlink_metadata(&path) else {
            result.skipped_count += 1;
            continue;
        };
        // Never follow directory symlinks: they can escape the chosen root or form cycles.
        if metadata.file_type().is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let is_directory = metadata.is_dir();
        let is_hidden = entry_is_hidden(&name, &metadata);
        if !options.show_hidden && is_hidden
            || path_is_excluded(&path, is_directory, &options.exclusions)
        {
            continue;
        }
        if is_directory && options.recursive {
            match std::fs::read_dir(&path) {
                Ok(directory) => directories.push(directory),
                Err(_) => result.skipped_count += 1,
            }
        }
        if !metadata.is_file() && !is_directory {
            continue;
        }
        if !query.is_empty()
            && !wildcard.as_ref().map_or_else(
                || name.to_lowercase().contains(&query),
                |pattern| pattern.is_match(name.to_lowercase()),
            )
        {
            continue;
        }
        if let Some(extensions) = &options.extensions {
            let extension = name
                .rsplit_once('.')
                .map(|(_, extension)| extension.to_lowercase());
            if is_directory || !extension.is_some_and(|extension| extensions.contains(&extension)) {
                continue;
            }
        }
        if !date_matches(&metadata, &options) {
            continue;
        }
        let Some(path) = path.to_str() else {
            result.skipped_count += 1;
            continue;
        };
        if result.results.len() == RESULT_LIMIT {
            result.truncated = true;
            break;
        }
        result.results.push(FileSearchEntry {
            name,
            path: path.into(),
            is_directory,
            is_hidden,
            icon_key: crate::file_previews::file_icon_key(std::path::Path::new(path), &metadata),
            created_at: metadata.created().ok().and_then(system_time_millis),
            modified_at: metadata.modified().ok().and_then(system_time_millis),
        });
    }
    Ok(sorted_snapshot(&result))
}

#[tauri::command]
pub fn cancel_file_search(
    webview: tauri::Webview,
    state: tauri::State<'_, FileSearchState>,
    request_id: String,
) -> Result<(), String> {
    if webview.label() != "main-content" {
        return Err("File Search is only available in the main workspace.".into());
    }
    state.cancel(&request_id)
}

#[tauri::command]
pub async fn search_files(
    webview: tauri::Webview,
    state: tauri::State<'_, FileSearchState>,
    request_id: String,
    on_update: tauri::ipc::Channel<FileSearchResult>,
    query: String,
    directory: Option<String>,
    recursive: Option<bool>,
    exclusions: Option<Vec<String>>,
    date_after: Option<i64>,
    date_before: Option<i64>,
    date_field: Option<String>,
    file_type: Option<String>,
    file_types: Option<Vec<String>>,
    show_hidden: Option<bool>,
) -> Result<FileSearchResult, String> {
    if webview.label() != "main-content" {
        return Err("File Search is only available in the main workspace.".into());
    }
    if query.len() > 4096 || query.contains('\0') {
        return Err("Enter a filename of at most 4096 bytes without NUL characters.".into());
    }
    if request_id.is_empty() || request_id.len() > 128 {
        return Err("Invalid file search request.".into());
    }
    let selected_types = file_types.unwrap_or_else(|| file_type.into_iter().collect());
    let extensions = selected_type_extensions(&selected_types)?;
    if query.trim().is_empty()
        && date_after.is_none()
        && date_before.is_none()
        && extensions.is_none()
    {
        return Ok(FileSearchResult::default());
    }
    let canceled = state.begin(&request_id)?;
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        if canceled.load(Ordering::Relaxed) {
            return Ok(FileSearchResult {
                cancelled: true,
                ..Default::default()
            });
        }
        let options = SearchOptions {
            directory: resolve_directory(directory.as_deref())?,
            query,
            recursive: recursive.unwrap_or(true),
            exclusions: normalize_exclusions(exclusions)?,
            extensions,
            show_hidden: show_hidden.unwrap_or(false),
            date_after,
            date_before,
            date_field: date_field.unwrap_or_else(|| "created".into()),
        };
        scan_files(options, &canceled, |result| {
            on_update.send(result.clone()).is_ok()
        })
    })
    .await;
    state.finish(&request_id);
    outcome.map_err(|error| format!("File search failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicU64;
    static NEXT_FIXTURE: AtomicU64 = AtomicU64::new(1);
    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "station-scanner-test-{}-{}",
                std::process::id(),
                NEXT_FIXTURE.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::create_dir(&path).unwrap();
            Self(path.canonicalize().unwrap())
        }
        fn file(&self, name: &str) -> PathBuf {
            let path = self.0.join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(&path, "fixture").unwrap();
            path
        }
        fn options(&self, file_type: &str) -> SearchOptions {
            SearchOptions {
                directory: self.0.clone(),
                query: String::new(),
                recursive: true,
                exclusions: normalize_exclusions(None).unwrap(),
                extensions: file_type_extensions(file_type).unwrap(),
                show_hidden: false,
                date_after: None,
                date_before: None,
                date_field: "modified".into(),
            }
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    fn search(options: SearchOptions) -> FileSearchResult {
        scan_files(options, &AtomicBool::new(false), |_| true).unwrap()
    }

    #[test]
    fn directory_listing_preserves_order_metadata_and_hidden_entries() {
        let fixture = Fixture::new();
        fixture.file("zebra.txt");
        fixture.file("Alpha.txt");
        fixture.file(".hidden");
        fixture.file("Zoo/child.txt");
        fixture.file("apple/child.txt");
        let listing = read_directory(fixture.0.to_str()).unwrap();
        let names: Vec<_> = listing
            .entries
            .iter()
            .map(|entry| entry.name.as_str())
            .collect();
        assert_eq!(names, ["apple", "Zoo", ".hidden", "Alpha.txt", "zebra.txt"]);
        for entry in &listing.entries {
            let metadata = std::fs::symlink_metadata(&entry.path).unwrap();
            assert_eq!(entry.is_directory, metadata.is_dir());
            assert_eq!(entry.is_hidden, entry.name.starts_with('.'));
            assert_eq!(
                entry.created_at,
                metadata.created().ok().and_then(system_time_millis)
            );
            assert_eq!(
                entry.modified_at,
                metadata.modified().ok().and_then(system_time_millis)
            );
            assert!(!entry.icon_key.is_empty());
        }
    }

    #[cfg(unix)]
    #[test]
    fn directory_listing_follows_directory_links_but_keeps_link_metadata() {
        use std::os::unix::fs::symlink;
        let fixture = Fixture::new();
        let file = fixture.file("target/item.txt");
        symlink(file.parent().unwrap(), fixture.0.join("folder-link")).unwrap();
        symlink(&file, fixture.0.join("file-link")).unwrap();
        symlink(fixture.0.join("missing"), fixture.0.join("broken-link")).unwrap();
        let listing = read_directory(fixture.0.to_str()).unwrap();
        for (name, is_directory) in [
            ("folder-link", true),
            ("file-link", false),
            ("broken-link", false),
        ] {
            let entry = listing
                .entries
                .iter()
                .find(|entry| entry.name == name)
                .unwrap();
            let metadata = std::fs::symlink_metadata(&entry.path).unwrap();
            assert_eq!(entry.is_directory, is_directory);
            assert_eq!(
                entry.modified_at,
                metadata.modified().ok().and_then(system_time_millis)
            );
            assert!(!entry.is_hidden);
        }
    }

    #[test]
    fn file_actions_require_an_existing_absolute_file() {
        let fixture = Fixture::new();
        assert!(validate_search_file_path("relative.txt").is_err());
        assert!(validate_search_file_path(fixture.0.to_str().unwrap()).is_err());
        assert!(
            validate_search_file_path(fixture.0.join("missing.txt").to_str().unwrap()).is_err()
        );
        for name in [
            "image with spaces.png",
            "document.pdf",
            "movie with spaces.MOV",
            "notes.txt",
            "$(literal); 'quoted'.txt",
        ] {
            let path = fixture.file(name);
            assert_eq!(
                validate_search_file_path(path.to_str().unwrap()).unwrap(),
                path
            );
        }
    }

    #[test]
    fn directory_shortcuts_validate_without_reading_contents_and_skip_invalid_paths() {
        let fixture = Fixture::new();
        fixture.file("Résumé & Photos/item.txt");
        let folder = fixture.0.join("Résumé & Photos");
        let result = describe_directories(vec![
            folder.to_string_lossy().into_owned(),
            folder.to_string_lossy().into_owned(),
            folder.join("item.txt").to_string_lossy().into_owned(),
            fixture.0.join("missing").to_string_lossy().into_owned(),
            "relative".into(),
        ])
        .unwrap();
        assert_eq!(result.len(), 1);
        assert_eq!(result[0].name, "Résumé & Photos");
        assert!(result[0].is_directory);
        assert!(!result[0].icon_key.is_empty());
        assert!(describe_directories(vec!["/".into(); 129]).is_err());
    }

    #[test]
    fn images_include_jpeg_png_svg_and_photoshop_without_any_index_or_mime_metadata() {
        let fixture = Fixture::new();
        for name in [
            "photo.JPG",
            "photo.jpeg",
            "image.PNG",
            "art.SVG",
            "design.psd",
            "notes.txt",
            "pretend.png.exe",
        ] {
            fixture.file(name);
        }
        std::fs::create_dir(fixture.0.join("folder.png")).unwrap();
        let result = search(fixture.options("images"));
        assert_eq!(result.results.len(), 5);
        assert!(result.results.iter().all(|entry| !entry.is_directory));
        assert_eq!(search(fixture.options("jpeg")).results.len(), 2);
        assert_eq!(search(fixture.options("png")).results[0].name, "image.PNG");
    }

    #[test]
    fn multiple_types_match_the_union_and_adobe_excludes_pdf() {
        let fixture = Fixture::new();
        for name in [
            "design.psd",
            "vector.ai",
            "layout.indd",
            "document.pdf",
            "photo.png",
            "notes.txt",
        ] {
            fixture.file(name);
        }
        assert_eq!(search(fixture.options("adobe")).results.len(), 3);
        assert!(!file_type_extensions("adobe")
            .unwrap()
            .unwrap()
            .contains("pdf"));
        let mut options = fixture.options("all");
        options.extensions = selected_type_extensions(&["adobe".into(), "pdf".into()]).unwrap();
        assert_eq!(search(options).results.len(), 4);
        let mut options = fixture.options("all");
        options.extensions =
            selected_type_extensions(&["images".into(), "photoshop".into()]).unwrap();
        assert_eq!(search(options).results.len(), 2); // overlapping formats produce one result
        assert!(selected_type_extensions(&[]).unwrap().is_none());
        assert!(selected_type_extensions(&["all".into(), "pdf".into()])
            .unwrap()
            .is_none());
        assert!(selected_type_extensions(&["pdf".into(), "invalid".into()]).is_err());
    }

    #[test]
    fn every_type_and_parent_group_matches_its_shared_catalog_formats() {
        let fixture = Fixture::new();
        let mut ids = HashSet::new();
        for definition in file_types() {
            assert!(ids.insert(&definition.id), "duplicate file type");
            for extension in &definition.extensions {
                fixture.file(&format!("sample.{}", extension.to_uppercase()));
            }
        }
        for definition in file_types()
            .iter()
            .filter(|definition| definition.id != "all")
        {
            let expected = file_type_extensions(&definition.id).unwrap().unwrap();
            let result = search(fixture.options(&definition.id));
            assert_eq!(
                result.results.len(),
                expected.len(),
                "{} must include every format and child type",
                definition.id
            );
        }
        assert!(file_type_extensions("unknown").is_err());
    }

    #[test]
    fn exclusions_are_pruned_before_descent_and_nonrecursive_search_stays_local() {
        let fixture = Fixture::new();
        fixture.file("keep.txt");
        fixture.file("sub/nested.txt");
        fixture.file("vendor/skipped.txt");
        fixture.file("node_modules/skipped.txt");
        fixture.file("archive/skipped.txt");
        let mut options = fixture.options("all");
        options.query = ".txt".into();
        options
            .exclusions
            .push(fixture.0.join("archive").to_string_lossy().into_owned());
        let result = search(options);
        assert_eq!(result.results.len(), 2);
        // Three excluded directories count once each; their children were never visited.
        assert_eq!(result.scanned_count, 6);
        let mut options = fixture.options("all");
        options.query = ".txt".into();
        options.recursive = false;
        assert_eq!(search(options).results.len(), 1);
    }

    #[test]
    fn hidden_toggle_controls_dotfiles_and_descendants() {
        let fixture = Fixture::new();
        fixture.file("visible.txt");
        fixture.file(".secret.txt");
        fixture.file(".hidden/nested.txt");
        let mut options = fixture.options("text");
        assert_eq!(search(options).results.len(), 1);
        options = fixture.options("text");
        options.show_hidden = true;
        assert_eq!(search(options).results.len(), 3);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn finder_hidden_flag_is_respected() {
        let fixture = Fixture::new();
        let path = fixture.file("secret.txt");
        assert!(std::process::Command::new("/usr/bin/chflags")
            .arg("hidden")
            .arg(&path)
            .status()
            .unwrap()
            .success());
        assert!(search(fixture.options("text")).results.is_empty());
        let listing = read_directory(fixture.0.to_str()).unwrap();
        assert!(listing.entries[0].is_hidden);
        std::os::unix::fs::symlink(&path, fixture.0.join("hidden-target-link")).unwrap();
        let listing = read_directory(fixture.0.to_str()).unwrap();
        assert!(listing.entries.iter().all(|entry| entry.is_hidden));
        let mut options = fixture.options("text");
        options.show_hidden = true;
        assert_eq!(search(options).results.len(), 1);
    }

    #[test]
    fn matches_names_literally_and_case_insensitively() {
        let fixture = Fixture::new();
        fixture.file("Résumé *?\"' $file.TXT");
        fixture.file("other.txt");
        let mut options = fixture.options("all");
        options.query = "RÉSUMÉ".into();
        assert_eq!(search(options).results.len(), 1);
    }

    #[test]
    fn wildcards_match_whole_names_and_other_pattern_characters_stay_literal() {
        let fixture = Fixture::new();
        fixture.file("Résumé [1]?.PNG");
        fixture.file("logo-final.png");
        fixture.file("logo-final.png.txt");
        fixture.file("other.jpg");
        let mut options = fixture.options("all");
        for (query, count) in [
            ("*.png", 2),
            ("logo*.png", 1),
            ("*umé [1]?.png", 1),
            ("*", 4),
            ("*.jpg", 1),
            ("*.gif", 0),
            ("logo", 2),
            ("[1]?", 1),
        ] {
            let mut matching = fixture.options("all");
            matching.query = query.into();
            assert_eq!(search(matching).results.len(), count, "{query}");
        }
        options.query = "logo-final.png".into();
        let entry = &search(options).results[0];
        assert!(entry.modified_at.is_some());
        #[cfg(target_os = "macos")]
        assert!(entry.created_at.is_some());
        assert!(!entry.icon_key.is_empty());
    }

    #[test]
    fn applies_modified_and_created_time_bounds_and_rejects_reversed_ranges() {
        let fixture = Fixture::new();
        let path = fixture.file("date.txt");
        let timestamp = UNIX_EPOCH + Duration::from_secs(1700000000);
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(timestamp))
            .unwrap();
        let mut options = fixture.options("text");
        options.date_after = Some(1700000000000);
        options.date_before = Some(1700000000001);
        assert_eq!(search(options).results.len(), 1);
        let mut options = fixture.options("text");
        options.date_before = Some(1700000000000);
        assert!(search(options).results.is_empty());
        if let Ok(created) = path.metadata().unwrap().created() {
            let time = system_time_millis(created).unwrap();
            let mut options = fixture.options("text");
            options.date_field = "created".into();
            options.date_after = Some(time);
            options.date_before = Some(time + 1);
            assert_eq!(search(options).results.len(), 1);
        }
        let mut options = fixture.options("text");
        options.date_after = Some(2);
        options.date_before = Some(1);
        assert!(scan_files(options, &AtomicBool::new(false), |_| true).is_err());
    }

    #[test]
    fn streams_partial_results_and_cancellation_preserves_them() {
        let fixture = Fixture::new();
        for index in 0..50 {
            fixture.file(&format!("file-{index}.txt"));
        }
        let canceled = AtomicBool::new(false);
        let mut updates = 0;
        let result = scan_files(fixture.options("text"), &canceled, |partial| {
            updates += 1;
            assert!(!partial.results.is_empty());
            canceled.store(true, Ordering::Relaxed);
            true
        })
        .unwrap();
        assert_eq!(updates, 1);
        assert!(result.cancelled);
        assert_eq!(result.results.len(), 1);
    }

    #[test]
    fn bounds_results_and_stops_before_entering_more_directories() {
        let fixture = Fixture::new();
        for index in 0..205 {
            fixture.file(&format!("file-{index}.txt"));
        }
        let result = search(fixture.options("text"));
        assert_eq!(result.results.len(), RESULT_LIMIT);
        assert!(result.truncated);
        assert_eq!(result.scanned_count, 201);
    }

    #[cfg(unix)]
    #[test]
    fn symlinks_do_not_escape_root_or_create_loops() {
        let fixture = Fixture::new();
        fixture.file("keep.txt");
        let outside = Fixture::new();
        outside.file("external.txt");
        std::os::unix::fs::symlink(&fixture.0, fixture.0.join("loop")).unwrap();
        std::os::unix::fs::symlink(&outside.0, fixture.0.join("outside")).unwrap();
        assert_eq!(search(fixture.options("text")).results.len(), 1);
    }

    #[test]
    fn cancellation_before_start_and_old_requests_cannot_cancel_new_requests() {
        let state = FileSearchState::default();
        state.cancel("old").unwrap();
        let old = state.begin("old").unwrap();
        assert!(old.load(Ordering::Relaxed));
        let new = state.begin("new").unwrap();
        state.cancel("old").unwrap();
        assert!(!new.load(Ordering::Relaxed));
        state.finish("old");
        state.finish("new");
        assert!(state.jobs.lock().unwrap().active.is_empty());
    }

    #[test]
    fn inaccessible_root_has_an_actionable_error_and_invalid_exclusions_are_rejected() {
        let fixture = Fixture::new();
        let mut options = fixture.options("text");
        options.directory.push("missing");
        assert!(scan_files(options, &AtomicBool::new(false), |_| true)
            .unwrap_err()
            .contains("Cannot read"));
        assert!(normalize_exclusions(Some(vec!["relative/path".into()])).is_err());
        assert_eq!(
            normalize_exclusions(Some(vec![])).unwrap(),
            Vec::<String>::new()
        );
    }
}
