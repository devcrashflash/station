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

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSearchEntry {
    name: String,
    path: String,
    is_directory: bool,
    is_hidden: bool,
}

fn path_is_hidden(path: &std::path::Path, directory: &std::path::Path) -> bool {
    if path
        .ancestors()
        .take_while(|ancestor| *ancestor != directory)
        .any(|ancestor| {
            ancestor
                .file_name()
                .is_some_and(|name| name.to_string_lossy().starts_with('.'))
        })
    {
        return true;
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        // UF_HIDDEN is the macOS filesystem flag used by Finder.
        return path
            .ancestors()
            .take_while(|ancestor| *ancestor != directory)
            .any(|ancestor| {
                ancestor
                    .metadata()
                    .is_ok_and(|metadata| metadata.st_flags() & 0x00008000 != 0)
            });
    }
    #[cfg(not(target_os = "macos"))]
    false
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
        entries.push(FileSearchEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            path: full_path.into(),
            is_directory: candidate.is_dir(),
            is_hidden: path_is_hidden(&candidate, &path),
        });
    }
    entries.sort_by(|left, right| {
        right
            .is_directory
            .cmp(&left.is_directory)
            .then(left.name.to_lowercase().cmp(&right.name.to_lowercase()))
            .then(left.path.cmp(&right.path))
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
        if !query.is_empty() && !name.to_lowercase().contains(&query) {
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
    let extensions = file_type_extensions(file_type.as_deref().unwrap_or("all"))?;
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
            date_field: date_field.unwrap_or_else(|| "modified".into()),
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
            .arg(path)
            .status()
            .unwrap()
            .success());
        assert!(search(fixture.options("text")).results.is_empty());
        let listing = read_directory(fixture.0.to_str()).unwrap();
        assert!(listing.entries[0].is_hidden);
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
        options.query = "RÉSUMÉ *?\"' $FILE".into();
        assert_eq!(search(options).results.len(), 1);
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
