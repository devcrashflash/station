#[path = "terminal_quickstart.rs"]
pub mod quickstart;

use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use rusqlite::{params, Connection as SqliteConnection};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    env, fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::{mpsc, Mutex, OnceLock},
    thread,
};
use tauri::{
    ipc::{Channel, InvokeResponseBody},
    Emitter, LogicalPosition, LogicalSize, Manager, Rect, Webview, WebviewUrl, Window, WindowEvent,
};
use tauri_plugin_opener::OpenerExt;

use super::{
    ai_sessions, db_error, get_app_setting, lifecycle, now_millis, set_app_setting, AppState,
};

pub const MAIN_TAB_ID: &str = "main";
const MAIN_WEBVIEW_LABEL: &str = "main-content";
const TAB_BAR_WEBVIEW_LABEL: &str = "tab-bar";
const TERMINAL_WEBVIEW_LABEL: &str = "terminal-workspace";
const APP_TITLE: &str = "Station by DevCrashFlash";
const TAB_BAR_HEIGHT: f64 = 25.0;
const DEFAULT_TERMINAL_TITLE: &str = "~";
const NEW_TAB_DIRECTORY_SETTING_KEY: &str = "terminal_new_tab_directory";
const NEW_PANE_DIRECTORY_SETTING_KEY: &str = "terminal_new_pane_directory";
const INACTIVE_PANE_OPACITY_SETTING_KEY: &str = "terminal_inactive_pane_opacity";
const CLOSE_TERMINALS_ON_APP_EXIT_SETTING_KEY: &str = "terminal_close_on_app_exit";
const SHOW_PROJECT_ICONS_SETTING_KEY: &str = "terminal_show_project_icons";
const COPY_ON_SELECTION_SETTING_KEY: &str = "terminal_copy_on_selection";
const FONT_FAMILY_SETTING_KEY: &str = "terminal_font_family";
const FONT_WEIGHT_SETTING_KEY: &str = "terminal_font_weight";
const FONT_STYLE_SETTING_KEY: &str = "terminal_font_style";
const FONT_SIZE_SETTING_KEY: &str = "terminal_font_size";
const LINE_HEIGHT_SETTING_KEY: &str = "terminal_line_height";
const HORIZONTAL_SPACING_SETTING_KEY: &str = "terminal_horizontal_spacing";
const SCROLLBACK_LINES_SETTING_KEY: &str = "terminal_scrollback_lines";
const SHORTCUTS_SETTING_KEY: &str = "terminal_shortcuts";
const DEFAULT_INACTIVE_PANE_OPACITY: f64 = 0.65;
const DEFAULT_FONT_FAMILY: &str =
    "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";
const DEFAULT_FONT_SIZE: f64 = 13.0;
const DEFAULT_LINE_HEIGHT: f64 = 100.0;
const DEFAULT_HORIZONTAL_SPACING: f64 = 100.0;
const DEFAULT_SCROLLBACK_LINES: u32 = 10_000;
const MAX_SCROLLBACK_LINES: u32 = 100_000;
const MAX_DETACHED_OUTPUT_BYTES: usize = 1024 * 1024;
const DETACHED_OUTPUT_TRUNCATED_NOTICE: &[u8] =
    b"\x1bc\r\n\x1b[33m[Earlier background terminal output was truncated.]\x1b[0m\r\n";
const DEFAULT_FONT_WEIGHT: u16 = 400;
const DEFAULT_FONT_STYLE: &str = "normal";
const PREFERRED_FONT_FAMILIES: [&str; 5] = [
    "SF Mono",
    "Menlo",
    "Consolas",
    "DejaVu Sans Mono",
    "Liberation Mono",
];
const STATION_SHIFT_ENTER_BEGIN: &str = "# >>> Station Shift+Enter integration >>>";
const STATION_SHIFT_ENTER_END: &str = "# <<< Station Shift+Enter integration <<<";

static TERMINAL_FONT_CATALOG: OnceLock<Vec<TerminalFontFamily>> = OnceLock::new();

fn app_window_title() -> String {
    format!("{APP_TITLE} ({})", env!("CARGO_PKG_VERSION"))
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalFontStyle {
    id: String,
    label: String,
    weight: u16,
    italic: bool,
    postscript_name: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalFontFamily {
    family: String,
    styles: Vec<TerminalFontStyle>,
}

#[derive(Debug, Clone)]
struct FontFaceCandidate {
    family: String,
    postscript_name: String,
    weight: u16,
    italic: bool,
    monospaced: bool,
}

#[cfg(target_os = "macos")]
const TERMINAL_BASE_PATH: &str = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
#[cfg(target_os = "linux")]
const TERMINAL_BASE_PATH: &str = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSettings {
    enabled: bool,
    new_tab_directory: Option<String>,
    new_pane_directory: Option<String>,
    inactive_pane_opacity: f64,
    close_terminals_on_app_exit: bool,
    copy_on_selection: bool,
    show_project_icons: bool,
    font_family: String,
    font_face: Option<String>,
    font_weight: u16,
    font_style: String,
    font_size: f64,
    line_height: f64,
    horizontal_spacing: f64,
    scrollback_lines: u32,
    shortcuts: TerminalShortcuts,
    quickstart_rules: Vec<quickstart::QuickstartRule>,
    profile_directory: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct TerminalShortcuts {
    quickstart: String,
    split_columns: String,
    split_rows: String,
    search: String,
    clear: String,
    zoom_in: String,
    zoom_out: String,
    focus_pane_left: String,
    focus_pane_right: String,
    focus_pane_up: String,
    focus_pane_down: String,
}

impl Default for TerminalShortcuts {
    fn default() -> Self {
        Self {
            quickstart: "CommandOrControl+KeyS".into(),
            split_columns: "CommandOrControl+KeyD".into(),
            split_rows: "CommandOrControl+Shift+KeyD".into(),
            search: "CommandOrControl+KeyF".into(),
            clear: "Super+KeyK".into(),
            zoom_in: "CommandOrControl+Equal".into(),
            zoom_out: "CommandOrControl+Minus".into(),
            focus_pane_left: default_pane_focus_shortcut("ArrowLeft"),
            focus_pane_right: default_pane_focus_shortcut("ArrowRight"),
            focus_pane_up: default_pane_focus_shortcut("ArrowUp"),
            focus_pane_down: default_pane_focus_shortcut("ArrowDown"),
        }
    }
}

fn default_pane_focus_shortcut(key: &str) -> String {
    #[cfg(target_os = "macos")]
    let modifier = "Super+Alt";
    #[cfg(not(target_os = "macos"))]
    let modifier = "Alt";
    format!("{modifier}+{key}")
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalSettingsInput {
    enabled: Option<bool>,
    new_tab_directory: Option<String>,
    new_pane_directory: Option<String>,
    inactive_pane_opacity: Option<f64>,
    close_terminals_on_app_exit: Option<bool>,
    copy_on_selection: Option<bool>,
    show_project_icons: Option<bool>,
    font_family: Option<String>,
    font_weight: Option<u16>,
    font_style: Option<String>,
    font_size: Option<f64>,
    line_height: Option<f64>,
    horizontal_spacing: Option<f64>,
    scrollback_lines: Option<i64>,
    shortcuts: Option<TerminalShortcuts>,
    quickstart_rules: Option<Vec<quickstart::QuickstartRule>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TerminalShellKind {
    Fish,
    Zsh,
    Bash,
}

impl TerminalShellKind {
    fn name(self) -> &'static str {
        match self {
            TerminalShellKind::Fish => "fish",
            TerminalShellKind::Zsh => "zsh",
            TerminalShellKind::Bash => "bash",
        }
    }

    fn integration_relative_path(self) -> &'static str {
        match self {
            TerminalShellKind::Fish => ".config/fish/conf.d/station-shift-enter.fish",
            TerminalShellKind::Zsh => ".config/station/shell-integration.zsh",
            TerminalShellKind::Bash => ".config/station/shell-integration.bash",
        }
    }

    fn startup_relative_path(self) -> Option<&'static str> {
        match self {
            TerminalShellKind::Fish => None,
            TerminalShellKind::Zsh => Some(".zshrc"),
            TerminalShellKind::Bash => Some(".bashrc"),
        }
    }
}

#[derive(Debug, Clone)]
struct DetectedTerminalShell {
    kind: Option<TerminalShellKind>,
    shell: Option<String>,
    shell_path: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalShellIntegrationStatus {
    shell: Option<String>,
    shell_path: Option<String>,
    supported: bool,
    target_config_path: Option<String>,
    startup_file_path: Option<String>,
    installed: bool,
    managed_file_installed: bool,
    source_block_installed: bool,
    message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTab {
    id: String,
    kind: &'static str,
    title: String,
    icon_directories: Vec<String>,
    closable: bool,
    running: bool,
    exit_code: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceTabsSnapshot {
    terminal_enabled: bool,
    tabs: Vec<WorkspaceTab>,
    active_tab_id: String,
    terminal_persistence_degraded: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum PaneNode {
    Pane {
        pane_id: String,
        title: String,
        cwd: Option<String>,
        running: bool,
        exit_code: Option<u32>,
    },
    Split {
        split_id: String,
        axis: SplitAxis,
        ratio: f64,
        first: Box<PaneNode>,
        second: Box<PaneNode>,
    },
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SplitAxis {
    Columns,
    Rows,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TerminalLayout {
    tab_id: String,
    focused_pane_id: String,
    root: PaneNode,
}

#[derive(Debug, Clone)]
struct TerminalTab {
    id: String,
    focused_pane_id: String,
    root: PaneNode,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum TerminalLifecycleEvent {
    Exited {
        exit_code: u32,
        signal: Option<String>,
    },
    Error {
        message: String,
    },
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalAttachmentResult {
    attachment_id: u64,
    shell: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedTerminalPath {
    index: usize,
    path: String,
}

struct TerminalAttachment {
    id: u64,
    on_output: Channel<InvokeResponseBody>,
    on_event: Channel<TerminalLifecycleEvent>,
}

#[derive(Default)]
struct DetachedOutputBuffer {
    chunks: VecDeque<Vec<u8>>,
    byte_len: usize,
    truncated: bool,
}

impl DetachedOutputBuffer {
    fn push(&mut self, chunk: Vec<u8>) {
        if chunk.is_empty() {
            return;
        }
        if chunk.len() > MAX_DETACHED_OUTPUT_BYTES {
            self.chunks.clear();
            self.byte_len = MAX_DETACHED_OUTPUT_BYTES;
            self.chunks
                .push_back(chunk[chunk.len() - MAX_DETACHED_OUTPUT_BYTES..].to_vec());
            self.truncated = true;
            return;
        }
        self.byte_len += chunk.len();
        self.chunks.push_back(chunk);
        while self.byte_len > MAX_DETACHED_OUTPUT_BYTES {
            if let Some(removed) = self.chunks.pop_front() {
                self.byte_len -= removed.len();
                self.truncated = true;
            }
        }
    }

    fn take(&mut self) -> (bool, VecDeque<Vec<u8>>) {
        let truncated = std::mem::take(&mut self.truncated);
        self.byte_len = 0;
        (truncated, std::mem::take(&mut self.chunks))
    }
}

struct TerminalSession {
    generation: u64,
    shell: String,
    process_id: Option<u32>,
    master: Box<dyn MasterPty + Send>,
    input: mpsc::Sender<Vec<u8>>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    attachment: Option<TerminalAttachment>,
    detached_output: DetachedOutputBuffer,
}

fn start_terminal_writer<F>(
    mut writer: Box<dyn Write + Send>,
    queued_input: mpsc::Receiver<Vec<u8>>,
    on_error: F,
) -> thread::JoinHandle<()>
where
    F: FnOnce(String) + Send + 'static,
{
    thread::spawn(move || {
        for data in queued_input {
            let result = writer.write_all(&data).and_then(|()| writer.flush());
            if let Err(error) = result {
                on_error(error.to_string());
                break;
            }
        }
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PaneProcess {
    tab_id: String,
    pane_id: String,
    process_id: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ProcessInfo {
    process_id: u32,
    parent_process_id: u32,
    command: String,
}

struct TerminalTabsRuntime {
    enabled: bool,
    tabs: Vec<TerminalTab>,
    active_tab_id: String,
    new_tab_directory: Option<String>,
    new_pane_directory: Option<String>,
    sessions: HashMap<String, TerminalSession>,
    pending_input: HashMap<String, Vec<u8>>,
    startup_input_gates: HashSet<String>,
    next_generation: u64,
    next_attachment_id: u64,
    persistence_revision: u64,
    persisted_revision: u64,
    persistence_degraded: bool,
    persistence_worker_running: bool,
}

pub struct TerminalTabsState {
    runtime: Mutex<TerminalTabsRuntime>,
}

impl PaneNode {
    fn pane(pane_id: impl Into<String>, title: impl Into<String>, cwd: Option<String>) -> Self {
        Self::Pane {
            pane_id: pane_id.into(),
            title: title.into(),
            cwd,
            running: false,
            exit_code: None,
        }
    }

    fn contains_pane(&self, target: &str) -> bool {
        match self {
            Self::Pane { pane_id, .. } => pane_id == target,
            Self::Split { first, second, .. } => {
                first.contains_pane(target) || second.contains_pane(target)
            }
        }
    }

    fn first_pane_id(&self) -> &str {
        match self {
            Self::Pane { pane_id, .. } => pane_id,
            Self::Split { first, .. } => first.first_pane_id(),
        }
    }

    fn pane_ids(&self, ids: &mut Vec<String>) {
        match self {
            Self::Pane { pane_id, .. } => ids.push(pane_id.clone()),
            Self::Split { first, second, .. } => {
                first.pane_ids(ids);
                second.pane_ids(ids);
            }
        }
    }

    fn pane_count(&self) -> usize {
        match self {
            Self::Pane { .. } => 1,
            Self::Split { first, second, .. } => first.pane_count() + second.pane_count(),
        }
    }

    fn find_pane(&self, target: &str) -> Option<&PaneNode> {
        match self {
            Self::Pane { pane_id, .. } if pane_id == target => Some(self),
            Self::Pane { .. } => None,
            Self::Split { first, second, .. } => {
                first.find_pane(target).or_else(|| second.find_pane(target))
            }
        }
    }

    fn find_pane_mut(&mut self, target: &str) -> Option<&mut PaneNode> {
        match self {
            Self::Pane { pane_id, .. } if pane_id == target => Some(self),
            Self::Pane { .. } => None,
            Self::Split { first, second, .. } => {
                if first.contains_pane(target) {
                    first.find_pane_mut(target)
                } else {
                    second.find_pane_mut(target)
                }
            }
        }
    }

    fn find_split_mut(&mut self, target: &str) -> Option<&mut PaneNode> {
        if matches!(self, Self::Split { split_id, .. } if split_id == target) {
            return Some(self);
        }
        match self {
            Self::Pane { .. } => None,
            Self::Split { first, second, .. } => {
                if let Some(node) = first.find_split_mut(target) {
                    Some(node)
                } else {
                    second.find_split_mut(target)
                }
            }
        }
    }

    fn replace_pane_with_split(
        &mut self,
        target: &str,
        split_id: String,
        axis: SplitAxis,
        new_pane: PaneNode,
    ) -> bool {
        match self {
            Self::Pane { pane_id, .. } if pane_id == target => {
                let original = self.clone();
                *self = Self::Split {
                    split_id,
                    axis,
                    ratio: 0.5,
                    first: Box::new(original),
                    second: Box::new(new_pane),
                };
                true
            }
            Self::Pane { .. } => false,
            Self::Split { first, second, .. } => {
                if first.contains_pane(target) {
                    first.replace_pane_with_split(target, split_id, axis, new_pane)
                } else {
                    second.replace_pane_with_split(target, split_id, axis, new_pane)
                }
            }
        }
    }

    fn insert_pane_beside(
        &mut self,
        target: &str,
        split_id: String,
        axis: SplitAxis,
        insert_first: bool,
        pane: PaneNode,
    ) -> bool {
        match self {
            Self::Pane { pane_id, .. } if pane_id == target => {
                let target_pane = self.clone();
                let (first, second) = if insert_first {
                    (pane, target_pane)
                } else {
                    (target_pane, pane)
                };
                *self = Self::Split {
                    split_id,
                    axis,
                    ratio: 0.5,
                    first: Box::new(first),
                    second: Box::new(second),
                };
                true
            }
            Self::Pane { .. } => false,
            Self::Split { first, second, .. } => {
                if first.contains_pane(target) {
                    first.insert_pane_beside(target, split_id, axis, insert_first, pane)
                } else {
                    second.insert_pane_beside(target, split_id, axis, insert_first, pane)
                }
            }
        }
    }

    fn move_pane(
        &mut self,
        source: &str,
        target: &str,
        split_id: String,
        axis: SplitAxis,
        insert_first: bool,
    ) -> Result<(), String> {
        if source == target {
            return Err("Source and target terminal panes must be different.".to_string());
        }
        let pane = self
            .find_pane(source)
            .cloned()
            .ok_or_else(|| "Unknown source terminal pane.".to_string())?;
        if !self.contains_pane(target) {
            return Err("Unknown target terminal pane.".to_string());
        }

        let (next_root, _) = self.clone().remove_pane(source);
        let mut next_root =
            next_root.ok_or_else(|| "Cannot move the final terminal pane.".to_string())?;
        if !next_root.insert_pane_beside(target, split_id, axis, insert_first, pane) {
            return Err("The target terminal pane no longer exists.".to_string());
        }
        *self = next_root;
        Ok(())
    }

    fn remove_pane(self, target: &str) -> (Option<PaneNode>, Option<String>) {
        match self {
            Self::Pane { pane_id, .. } if pane_id == target => (None, None),
            Self::Pane { .. } => (Some(self), None),
            Self::Split {
                split_id,
                axis,
                ratio,
                first,
                second,
            } => {
                if first.contains_pane(target) {
                    let (next_first, focus) = first.remove_pane(target);
                    match next_first {
                        Some(next_first) => (
                            Some(Self::Split {
                                split_id,
                                axis,
                                ratio,
                                first: Box::new(next_first),
                                second,
                            }),
                            focus,
                        ),
                        None => {
                            let focus = second.first_pane_id().to_string();
                            (Some(*second), Some(focus))
                        }
                    }
                } else {
                    let (next_second, focus) = second.remove_pane(target);
                    match next_second {
                        Some(next_second) => (
                            Some(Self::Split {
                                split_id,
                                axis,
                                ratio,
                                first,
                                second: Box::new(next_second),
                            }),
                            focus,
                        ),
                        None => {
                            let focus = first.first_pane_id().to_string();
                            (Some(*first), Some(focus))
                        }
                    }
                }
            }
        }
    }

    fn reset_lifecycle(&mut self) {
        match self {
            Self::Pane {
                running, exit_code, ..
            } => {
                *running = false;
                *exit_code = None;
            }
            Self::Split { first, second, .. } => {
                first.reset_lifecycle();
                second.reset_lifecycle();
            }
        }
    }

    fn any_running(&self) -> bool {
        match self {
            Self::Pane { running, .. } => *running,
            Self::Split { first, second, .. } => first.any_running() || second.any_running(),
        }
    }
}

impl TerminalTab {
    fn new(id: String, title: String) -> Self {
        Self::new_with_cwd(id, title, None)
    }

    fn new_with_cwd(id: String, title: String, cwd: Option<String>) -> Self {
        Self {
            focused_pane_id: id.clone(),
            root: PaneNode::pane(id.clone(), title, cwd),
            id,
        }
    }

    fn layout(&self) -> TerminalLayout {
        TerminalLayout {
            tab_id: self.id.clone(),
            focused_pane_id: self.focused_pane_id.clone(),
            root: self.root.clone(),
        }
    }

    fn focused_pane(&self) -> &PaneNode {
        self.root
            .find_pane(&self.focused_pane_id)
            .unwrap_or(&self.root)
    }

    fn title(&self) -> String {
        match self.focused_pane() {
            PaneNode::Pane { title, .. } => title.clone(),
            PaneNode::Split { .. } => DEFAULT_TERMINAL_TITLE.to_string(),
        }
    }

    fn exit_code(&self) -> Option<u32> {
        if self.root.any_running() {
            return None;
        }
        match self.focused_pane() {
            PaneNode::Pane { exit_code, .. } => *exit_code,
            PaneNode::Split { .. } => None,
        }
    }

    fn snapshot(&self) -> WorkspaceTab {
        WorkspaceTab {
            id: self.id.clone(),
            kind: "terminal",
            title: self.title(),
            icon_directories: {
                let mut ids = Vec::new();
                self.root.pane_ids(&mut ids);
                ids.iter()
                    .filter_map(|id| match self.root.find_pane(id) {
                        Some(PaneNode::Pane { cwd, .. }) => cwd.clone(),
                        _ => None,
                    })
                    .collect()
            },
            closable: true,
            running: self.root.any_running(),
            exit_code: self.exit_code(),
        }
    }
}

impl TerminalTabsState {
    fn snapshot(&self) -> Result<WorkspaceTabsSnapshot, String> {
        let runtime = self.runtime.lock().map_err(db_error)?;
        Ok(snapshot_from_runtime(&runtime))
    }
}

fn snapshot_from_runtime(runtime: &TerminalTabsRuntime) -> WorkspaceTabsSnapshot {
    let mut tabs = Vec::with_capacity(runtime.tabs.len() + 1);
    tabs.push(WorkspaceTab {
        id: MAIN_TAB_ID.to_string(),
        kind: "main",
        title: "Inbox".to_string(),
        icon_directories: Vec::new(),
        closable: false,
        running: true,
        exit_code: None,
    });
    if runtime.enabled {
        tabs.extend(runtime.tabs.iter().map(TerminalTab::snapshot));
    }
    WorkspaceTabsSnapshot {
        terminal_enabled: runtime.enabled,
        tabs,
        active_tab_id: runtime.active_tab_id.clone(),
        terminal_persistence_degraded: runtime.persistence_degraded,
    }
}

pub fn init_terminal_schema(db: &SqliteConnection) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS terminal_tabs (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            position INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            layout_json TEXT NOT NULL DEFAULT ''
        );",
    )?;
    let has_layout: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_table_info('terminal_tabs') WHERE name = 'layout_json')",
        [],
        |row| row.get(0),
    )?;
    if !has_layout {
        db.execute(
            "ALTER TABLE terminal_tabs ADD COLUMN layout_json TEXT NOT NULL DEFAULT ''",
            [],
        )?;
    }
    Ok(())
}

fn load_runtime(db: &SqliteConnection) -> Result<TerminalTabsRuntime, String> {
    let mut statement = db
        .prepare(
            "SELECT id, title, layout_json FROM terminal_tabs ORDER BY position ASC, created_at ASC",
        )
        .map_err(db_error)?;
    let tabs = statement
        .query_map([], |row| {
            let id: String = row.get(0)?;
            let title: String = row.get(1)?;
            let layout_json: String = row.get(2)?;
            let mut tab = serde_json::from_str::<TerminalLayout>(&layout_json)
                .ok()
                .filter(|layout| {
                    layout.tab_id == id && layout.root.contains_pane(&layout.focused_pane_id)
                })
                .map(|layout| TerminalTab {
                    id: layout.tab_id,
                    focused_pane_id: layout.focused_pane_id,
                    root: layout.root,
                })
                .unwrap_or_else(|| TerminalTab::new(id, title));
            tab.root.reset_lifecycle();
            Ok(tab)
        })
        .map_err(db_error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(db_error)?;
    Ok(TerminalTabsRuntime {
        enabled: terminal_enabled(db),
        tabs,
        active_tab_id: MAIN_TAB_ID.to_string(),
        new_tab_directory: get_app_setting(db, NEW_TAB_DIRECTORY_SETTING_KEY)
            .ok()
            .flatten(),
        new_pane_directory: get_app_setting(db, NEW_PANE_DIRECTORY_SETTING_KEY)
            .ok()
            .flatten(),
        sessions: HashMap::new(),
        pending_input: HashMap::new(),
        startup_input_gates: HashSet::new(),
        next_generation: 1,
        next_attachment_id: 1,
        persistence_revision: 0,
        persisted_revision: 0,
        persistence_degraded: false,
        persistence_worker_running: false,
    })
}

pub fn initialize_state(db: &SqliteConnection) -> Result<TerminalTabsState, String> {
    if close_terminals_on_app_exit(db) {
        db.execute("DELETE FROM terminal_tabs", [])
            .map_err(db_error)?;
    }
    Ok(TerminalTabsState {
        runtime: Mutex::new(load_runtime(db)?),
    })
}

fn terminal_enabled(db: &SqliteConnection) -> bool {
    get_app_setting(db, "terminal_enabled")
        .ok()
        .flatten()
        .as_deref()
        != Some("false")
}

fn ensure_terminal_enabled(runtime: &TerminalTabsRuntime) -> Result<(), String> {
    if runtime.enabled {
        Ok(())
    } else {
        Err("Terminal is disabled in Settings.".into())
    }
}

fn workspace_tab_bar_height(window: &Window) -> f64 {
    let state = window.state::<TerminalTabsState>();
    let enabled = state
        .runtime
        .lock()
        .map(|runtime| runtime.enabled)
        .unwrap_or(true);
    if enabled {
        TAB_BAR_HEIGHT
    } else {
        0.0
    }
}

fn content_size(window: &Window) -> Result<LogicalSize<f64>, String> {
    let scale_factor = window.scale_factor().map_err(db_error)?;
    let size = window
        .inner_size()
        .map_err(db_error)?
        .to_logical::<f64>(scale_factor);
    Ok(LogicalSize::new(
        size.width,
        (size.height - workspace_tab_bar_height(window)).max(1.0),
    ))
}

fn webview_rect(position: LogicalPosition<f64>, size: LogicalSize<f64>) -> Rect {
    Rect {
        position: position.into(),
        size: size.into(),
    }
}

fn layout_webviews(window: &Window) -> Result<(), String> {
    let scale_factor = window.scale_factor().map_err(db_error)?;
    let window_size = window
        .inner_size()
        .map_err(db_error)?
        .to_logical::<f64>(scale_factor);
    let tab_bar_height = workspace_tab_bar_height(window);
    let content_height = (window_size.height - tab_bar_height).max(1.0);
    let content_rect = webview_rect(
        LogicalPosition::new(0.0, 0.0),
        LogicalSize::new(window_size.width, content_height),
    );
    let tab_bar_rect = webview_rect(
        LogicalPosition::new(0.0, content_height),
        LogicalSize::new(
            window_size.width,
            tab_bar_height.max(1.0).min(window_size.height),
        ),
    );
    for webview in window.webviews() {
        let rect = if webview.label() == TAB_BAR_WEBVIEW_LABEL {
            tab_bar_rect
        } else {
            content_rect
        };
        webview.set_bounds(rect).map_err(db_error)?;
        if webview.label() == TAB_BAR_WEBVIEW_LABEL {
            if tab_bar_height > 0.0 {
                webview.show().map_err(db_error)?;
            } else {
                webview.hide().map_err(db_error)?;
            }
        }
    }
    Ok(())
}

pub fn setup_workspace_window(
    app: &mut tauri::App,
    show_on_startup: bool,
) -> Result<(), Box<dyn std::error::Error>> {
    let window = tauri::window::WindowBuilder::new(app, "main")
        .title(app_window_title())
        .inner_size(1400.0, 900.0)
        .visible(false)
        .build()?;
    let size = content_size(&window).map_err(std::io::Error::other)?;
    let profile_webview = |builder: tauri::webview::WebviewBuilder<tauri::Wry>| {
        #[cfg(target_os = "macos")]
        if let Some(identifier) = crate::clean_dev_data_store_identifier(app.config()) {
            return builder.data_store_identifier(identifier);
        }
        builder
    };
    window.add_child(
        profile_webview(tauri::webview::WebviewBuilder::new(
            MAIN_WEBVIEW_LABEL,
            WebviewUrl::App("index.html?surface=main".into()),
        )),
        LogicalPosition::new(0.0, 0.0),
        size,
    )?;
    window.add_child(
        profile_webview(tauri::webview::WebviewBuilder::new(
            TERMINAL_WEBVIEW_LABEL,
            WebviewUrl::App("index.html?surface=terminal".into()),
        )),
        LogicalPosition::new(0.0, 0.0),
        size,
    )?;
    window.add_child(
        profile_webview(tauri::webview::WebviewBuilder::new(
            TAB_BAR_WEBVIEW_LABEL,
            WebviewUrl::App("index.html?surface=tab-bar".into()),
        )),
        LogicalPosition::new(0.0, size.height),
        LogicalSize::new(size.width, TAB_BAR_HEIGHT),
    )?;
    let active_tab_id = {
        let state = app.state::<TerminalTabsState>();
        let runtime = state.runtime.lock().map_err(db_error)?;
        runtime.active_tab_id.clone()
    };
    apply_active_webview(app.handle(), &active_tab_id).map_err(std::io::Error::other)?;
    layout_webviews(&window).map_err(std::io::Error::other)?;

    let resize_window = window.clone();
    let cleanup_app = app.handle().clone();
    window.on_window_event(move |event| {
        if matches!(
            event,
            WindowEvent::Resized(_) | WindowEvent::ScaleFactorChanged { .. }
        ) {
            if let Err(error) = layout_webviews(&resize_window) {
                eprintln!("Could not resize workspace webviews: {error}");
            }
        } else if let WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            #[cfg(target_os = "macos")]
            if let Err(error) = lifecycle::hide_workspace(&cleanup_app) {
                eprintln!("Could not hide Station: {error}");
            }
            #[cfg(not(target_os = "macos"))]
            cleanup_app.exit(0);
        } else if matches!(event, WindowEvent::Destroyed) {
            let state = cleanup_app.state::<TerminalTabsState>();
            if let Ok(mut runtime) = state.runtime.lock() {
                let pane_ids = runtime.sessions.keys().cloned().collect::<Vec<_>>();
                for pane_id in pane_ids {
                    terminate_session(&mut runtime, &pane_id);
                }
            };
        }
    });
    if show_on_startup {
        window.show()?;
    }
    Ok(())
}

fn validate_management_caller(webview: &Webview) -> Result<(), String> {
    if management_label_allowed(webview.label()) {
        Ok(())
    } else {
        Err("This webview cannot manage workspace tabs.".to_string())
    }
}

fn management_label_allowed(label: &str) -> bool {
    label == MAIN_WEBVIEW_LABEL || label == TAB_BAR_WEBVIEW_LABEL || label == TERMINAL_WEBVIEW_LABEL
}

fn quick_capture_label_allowed(label: &str) -> bool {
    label == "quick-capture"
}

fn ai_session_terminal_label_allowed(label: &str) -> bool {
    label == MAIN_WEBVIEW_LABEL || quick_capture_label_allowed(label)
}

fn validate_terminal_caller(webview: &Webview, _tab_id: &str) -> Result<(), String> {
    if webview.label() == TERMINAL_WEBVIEW_LABEL {
        Ok(())
    } else {
        Err("Terminal commands must originate from the terminal workspace.".to_string())
    }
}

fn validate_pane(runtime: &TerminalTabsRuntime, tab_id: &str, pane_id: &str) -> Result<(), String> {
    let tab = runtime
        .tabs
        .iter()
        .find(|tab| tab.id == tab_id)
        .ok_or_else(|| "Unknown terminal tab.".to_string())?;
    if tab.root.contains_pane(pane_id) {
        Ok(())
    } else {
        Err("Unknown terminal pane.".to_string())
    }
}

fn persist_tab_snapshot(app: &tauri::AppHandle, tabs: &[TerminalTab]) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut db = state.db.lock().map_err(db_error)?;
    persist_tabs_to_db(&mut db, tabs)
}

fn persist_tabs_to_db(db: &mut SqliteConnection, tabs: &[TerminalTab]) -> Result<(), String> {
    let transaction = db.transaction().map_err(db_error)?;
    transaction
        .execute("DELETE FROM terminal_tabs", [])
        .map_err(db_error)?;
    let now = now_millis();
    for (position, tab) in tabs.iter().enumerate() {
        let layout_json = serde_json::to_string(&tab.layout()).map_err(db_error)?;
        transaction.execute(
            "INSERT INTO terminal_tabs (id, title, position, created_at, updated_at, layout_json)
             VALUES (?1, ?2, ?3, ?4, ?4, ?5)",
            params![tab.id, tab.title(), position as i64, now, layout_json],
        ).map_err(db_error)?;
    }
    transaction.commit().map_err(db_error)
}

fn mark_terminal_tabs_dirty(runtime: &mut TerminalTabsRuntime) {
    runtime.persistence_revision = runtime.persistence_revision.saturating_add(1);
}

fn begin_terminal_persistence(runtime: &mut TerminalTabsRuntime) -> bool {
    if runtime.persistence_worker_running
        || runtime.persistence_revision <= runtime.persisted_revision
    {
        return false;
    }
    runtime.persistence_worker_running = true;
    true
}

fn finish_terminal_persistence(
    runtime: &mut TerminalTabsRuntime,
    revision: u64,
    succeeded: bool,
) -> (bool, bool) {
    let was_degraded = runtime.persistence_degraded;
    let retry = if succeeded {
        runtime.persisted_revision = runtime.persisted_revision.max(revision);
        let retry = runtime.persistence_revision > revision;
        if !retry {
            runtime.persistence_degraded = false;
            runtime.persistence_worker_running = false;
        }
        retry
    } else {
        runtime.persistence_degraded = true;
        let retry = runtime.persistence_revision > revision;
        if !retry {
            runtime.persistence_worker_running = false;
        }
        retry
    };
    (was_degraded != runtime.persistence_degraded, retry)
}

fn terminal_persistence_payload(
    state: &TerminalTabsState,
) -> Result<(u64, Vec<TerminalTab>), String> {
    let runtime = state.runtime.lock().map_err(db_error)?;
    Ok((runtime.persistence_revision, runtime.tabs.clone()))
}

fn persist_terminal_tabs_in_background(app: &tauri::AppHandle) {
    let state = app.state::<TerminalTabsState>();
    {
        let Ok(mut runtime) = state.runtime.lock() else {
            return;
        };
        if !begin_terminal_persistence(&mut runtime) {
            return;
        }
    }

    let worker_app = app.clone();
    tauri::async_runtime::spawn_blocking(move || loop {
        let (revision, tabs) = {
            let state = worker_app.state::<TerminalTabsState>();
            let Ok(payload) = terminal_persistence_payload(state.inner()) else {
                return;
            };
            payload
        };
        let result = persist_tab_snapshot(&worker_app, &tabs);
        let (snapshot, status_changed, retry) = {
            let state = worker_app.state::<TerminalTabsState>();
            let Ok(mut runtime) = state.runtime.lock() else {
                return;
            };
            if let Err(ref error) = result {
                eprintln!("Could not persist terminal tabs: {error}");
            }
            let (status_changed, retry) =
                finish_terminal_persistence(&mut runtime, revision, result.is_ok());
            (snapshot_from_runtime(&runtime), status_changed, retry)
        };
        if status_changed {
            emit_snapshot(&worker_app, &snapshot);
        }
        if !retry {
            return;
        }
    });
}

fn emit_snapshot(app: &tauri::AppHandle, snapshot: &WorkspaceTabsSnapshot) {
    let _ = app.emit_to(TAB_BAR_WEBVIEW_LABEL, "workspace-tabs-changed", snapshot);
    let _ = app.emit_to(TERMINAL_WEBVIEW_LABEL, "workspace-tabs-changed", snapshot);
}

fn emit_layout(app: &tauri::AppHandle, layout: &TerminalLayout) {
    let _ = app.emit_to(TERMINAL_WEBVIEW_LABEL, "terminal-layout-changed", layout);
}

fn active_content_webview_label(tab_id: &str) -> &'static str {
    if tab_id == MAIN_TAB_ID {
        MAIN_WEBVIEW_LABEL
    } else {
        TERMINAL_WEBVIEW_LABEL
    }
}

fn apply_active_webview(app: &tauri::AppHandle, tab_id: &str) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "The main window is unavailable.".to_string())?;
    let active_label = active_content_webview_label(tab_id);
    for webview in window.webviews() {
        if webview.label() == TAB_BAR_WEBVIEW_LABEL {
            continue;
        }
        if webview.label() == active_label {
            webview.show().map_err(db_error)?;
            webview.set_focus().map_err(db_error)?;
        } else {
            webview.hide().map_err(db_error)?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn list_workspace_tabs(
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
) -> Result<WorkspaceTabsSnapshot, String> {
    validate_management_caller(&webview)?;
    state.snapshot()
}

#[tauri::command]
pub fn get_terminal_layout(
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
) -> Result<TerminalLayout, String> {
    validate_terminal_caller(&webview, &tab_id)?;
    let runtime = state.runtime.lock().map_err(db_error)?;
    runtime
        .tabs
        .iter()
        .find(|tab| tab.id == tab_id)
        .map(TerminalTab::layout)
        .ok_or_else(|| "Unknown terminal tab.".to_string())
}

#[tauri::command]
pub async fn create_terminal_tab(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    defer_input: bool,
    cwd: Option<String>,
) -> Result<WorkspaceTabsSnapshot, String> {
    validate_management_caller(&webview)?;
    create_terminal_tab_inner(&app, &state, defer_input, cwd)
}

fn create_terminal_tab_inner(
    app: &tauri::AppHandle,
    state: &TerminalTabsState,
    defer_input: bool,
    cwd: Option<String>,
) -> Result<WorkspaceTabsSnapshot, String> {
    let requested_directory = if let Some(cwd) = cwd {
        let path = PathBuf::from(&cwd);
        if !path.is_absolute() || !path.is_dir() {
            return Err(
                "The terminal working directory must be an existing absolute directory."
                    .to_string(),
            );
        }
        Some(cwd)
    } else {
        None
    };
    let (tab_id, snapshot) = {
        let mut runtime = state.runtime.lock().map_err(db_error)?;
        ensure_terminal_enabled(&runtime)?;
        let new_tab_directory = requested_directory.or_else(|| runtime.new_tab_directory.clone());
        let tab_id = super::new_id("terminal_tab");
        runtime.tabs.push(TerminalTab::new_with_cwd(
            tab_id.clone(),
            DEFAULT_TERMINAL_TITLE.to_string(),
            new_tab_directory,
        ));
        if defer_input {
            runtime.startup_input_gates.insert(tab_id.clone());
        }
        runtime.active_tab_id = tab_id.clone();
        mark_terminal_tabs_dirty(&mut runtime);
        (tab_id, snapshot_from_runtime(&runtime))
    };
    if !defer_input {
        apply_active_webview(app, &tab_id)?;
    }
    emit_snapshot(app, &snapshot);
    persist_terminal_tabs_in_background(app);
    Ok(snapshot)
}

fn ai_session_terminal_command(provider: &str, session_id: &str) -> Result<String, String> {
    if session_id.is_empty()
        || session_id.len() > 128
        || !session_id
            .chars()
            .all(|character| character.is_ascii_alphanumeric() || matches!(character, '-' | '_'))
    {
        return Err("Invalid AI session identifier.".to_string());
    }

    match provider {
        "codex" => Ok(format!("codex resume {session_id}\r")),
        "claude" => Ok(format!("claude --resume {session_id}\r")),
        _ => Err("Unsupported AI session provider.".to_string()),
    }
}

fn ai_prompt_terminal_command(provider: &str, prompt: &str) -> Result<String, String> {
    let executable = match provider {
        "codex" => "codex",
        "claude" => "claude",
        _ => return Err("Unsupported AI Prompt agent.".to_string()),
    };
    if prompt.contains('\0') {
        return Err("AI Prompt text contains an unsupported null character.".to_string());
    }

    #[cfg(not(windows))]
    {
        let quoted = prompt.replace('\'', "'\"'\"'");
        Ok(format!("{executable} '{quoted}'\r"))
    }

    #[cfg(windows)]
    {
        let prompt_base64 = BASE64_STANDARD.encode(prompt.as_bytes());
        let script = format!(
            "& {executable} ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('{prompt_base64}')))"
        );
        let encoded_script = BASE64_STANDARD.encode(
            script
                .encode_utf16()
                .flat_map(u16::to_le_bytes)
                .collect::<Vec<_>>(),
        );
        Ok(format!(
            "powershell.exe -NoLogo -NoProfile -EncodedCommand {encoded_script}\r"
        ))
    }
}

pub(crate) fn open_ai_prompt_terminal(
    app: &tauri::AppHandle,
    state: &TerminalTabsState,
    provider: &str,
    prompt: &str,
    cwd: String,
) -> Result<(), String> {
    let command = ai_prompt_terminal_command(provider, prompt)?;
    let snapshot = create_terminal_tab_inner(app, state, true, Some(cwd))?;
    complete_terminal_startup_input_inner(app, state, &snapshot.active_tab_id, command)?;
    show_and_focus_workspace_window(app)
}

fn parse_process_list(output: &str) -> Vec<ProcessInfo> {
    output
        .lines()
        .filter_map(|line| {
            let mut fields = line.split_whitespace();
            let process_id = fields.next()?.parse().ok()?;
            let parent_process_id = fields.next()?.parse().ok()?;
            let command = fields.collect::<Vec<_>>().join(" ");
            (!command.is_empty()).then_some(ProcessInfo {
                process_id,
                parent_process_id,
                command,
            })
        })
        .collect()
}

fn process_list() -> Option<Vec<ProcessInfo>> {
    let output = std::process::Command::new("ps")
        .args(["-axo", "pid=,ppid=,command="])
        .output()
        .ok()?;
    output
        .status
        .success()
        .then(|| parse_process_list(&String::from_utf8_lossy(&output.stdout)))
}

fn codex_cli_command(command: &str) -> bool {
    command.split_whitespace().take(3).any(|token| {
        Path::new(token)
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| matches!(name, "codex" | "codex.exe" | "codex.js"))
    })
}

fn claude_cli_command(command: &str) -> bool {
    command.split_whitespace().take(3).any(|token| {
        let normalized = token.replace('\\', "/").to_ascii_lowercase();
        (!normalized.contains("/claude.app/")
            && normalized
                .rsplit('/')
                .next()
                .is_some_and(|name| matches!(name, "claude" | "claude.exe" | "claude.js")))
            || normalized.contains("/@anthropic-ai/claude-code/")
            || normalized.contains("/.local/share/claude/versions/")
    })
}

fn claude_command_session_ids(command: &str) -> Vec<String> {
    let fields = command.split_whitespace().collect::<Vec<_>>();
    let mut session_ids = fields
        .windows(2)
        .filter(|fields| matches!(fields[0], "--resume" | "-r" | "--session-id"))
        .map(|fields| fields[1].to_string())
        .collect::<Vec<_>>();
    session_ids.extend(fields.iter().filter_map(|field| {
        field
            .strip_prefix("--resume=")
            .or_else(|| field.strip_prefix("--session-id="))
            .map(str::to_string)
    }));
    session_ids
}

fn parse_claude_live_session(content: &str, process_id: u32) -> Option<String> {
    let value = serde_json::from_str::<serde_json::Value>(content).ok()?;
    (value.get("pid")?.as_u64()? == u64::from(process_id))
        .then(|| value.get("sessionId")?.as_str().map(str::to_string))?
}

fn claude_live_session_id(process_id: u32) -> Option<String> {
    let claude_home = std::env::var_os("CLAUDE_CONFIG_DIR")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(PathBuf::from)
                .map(|path| path.join(".claude"))
        })?;
    let content = std::fs::read_to_string(
        claude_home
            .join("sessions")
            .join(format!("{process_id}.json")),
    )
    .ok()?;
    parse_claude_live_session(&content, process_id)
}

fn process_descends_from(process_id: u32, ancestor_id: u32, parents: &HashMap<u32, u32>) -> bool {
    let mut current = process_id;
    let mut visited = HashSet::new();
    while visited.insert(current) {
        if current == ancestor_id {
            return true;
        }
        let Some(parent) = parents.get(&current) else {
            return false;
        };
        current = *parent;
    }
    false
}

fn codex_rollout_session_id(path: &Path) -> Option<String> {
    let components = path
        .components()
        .filter_map(|component| component.as_os_str().to_str())
        .collect::<Vec<_>>();
    let in_codex_sessions = components.windows(2).any(|window| {
        window[0] == ".codex" && matches!(window[1], "sessions" | "archived_sessions")
    });
    if !in_codex_sessions {
        return None;
    }
    let Some(stem) = path
        .file_name()
        .and_then(|name| name.to_str())
        .and_then(|name| name.strip_suffix(".jsonl"))
        .and_then(|name| name.strip_prefix("rollout-"))
    else {
        return None;
    };
    let Some((_, time_and_session)) = stem.split_once('T') else {
        return None;
    };
    let mut fields = time_and_session.splitn(4, '-');
    let has_timestamp = fields.next().is_some_and(|value| value.len() == 2)
        && fields.next().is_some_and(|value| value.len() == 2)
        && fields.next().is_some_and(|value| value.len() == 2);
    if !has_timestamp {
        return None;
    }
    fields.next().map(str::to_string)
}

fn claude_transcript_session_id(path: &Path) -> Option<String> {
    if !path
        .components()
        .any(|component| component.as_os_str() == "projects")
    {
        return None;
    }
    path.file_name()
        .and_then(|name| name.to_str())
        .and_then(|name| name.strip_suffix(".jsonl"))
        .map(str::to_string)
}

#[cfg(target_os = "macos")]
fn process_open_files(process_id: u32) -> Vec<PathBuf> {
    let output = std::process::Command::new("/usr/sbin/lsof")
        .args(["-p", &process_id.to_string(), "-Fn"])
        .output();
    let Ok(output) = output else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| line.strip_prefix('n'))
        .map(PathBuf::from)
        .collect()
}

#[cfg(target_os = "linux")]
fn process_open_files(process_id: u32) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(format!("/proc/{process_id}/fd")) else {
        return Vec::new();
    };
    entries
        .filter_map(Result::ok)
        .filter_map(|entry| std::fs::read_link(entry.path()).ok())
        .collect()
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn process_open_files(_process_id: u32) -> Vec<PathBuf> {
    Vec::new()
}

fn find_matching_ai_panes(
    panes: &[PaneProcess],
    processes: &[ProcessInfo],
    sessions: &HashSet<(String, String)>,
    mut open_files: impl FnMut(u32) -> Vec<PathBuf>,
    mut live_claude_session: impl FnMut(u32) -> Option<String>,
) -> Vec<PaneProcess> {
    let parents = processes
        .iter()
        .map(|process| (process.process_id, process.parent_process_id))
        .collect::<HashMap<_, _>>();
    let mut matches = Vec::new();
    for pane in panes {
        for process in processes
            .iter()
            .filter(|process| process_descends_from(process.process_id, pane.process_id, &parents))
        {
            let provider = if codex_cli_command(&process.command) {
                "codex"
            } else if claude_cli_command(&process.command) {
                "claude"
            } else {
                continue;
            };
            let mut detected_session_ids = if provider == "claude" {
                claude_command_session_ids(&process.command)
            } else {
                Vec::new()
            };
            if provider == "claude" {
                detected_session_ids.extend(live_claude_session(process.process_id));
            }
            detected_session_ids.extend(open_files(process.process_id).iter().filter_map(|path| {
                match provider {
                    "codex" => codex_rollout_session_id(path),
                    "claude" => claude_transcript_session_id(path),
                    _ => None,
                }
            }));
            if detected_session_ids
                .iter()
                .any(|session_id| sessions.contains(&(provider.to_string(), session_id.clone())))
            {
                matches.push(pane.clone());
                break;
            }
        }
    }
    matches
}

fn find_matching_ai_pane(
    panes: &[PaneProcess],
    processes: &[ProcessInfo],
    provider: &str,
    session_id: &str,
    open_files: impl FnMut(u32) -> Vec<PathBuf>,
    live_claude_session: impl FnMut(u32) -> Option<String>,
) -> Option<PaneProcess> {
    find_matching_ai_panes(
        panes,
        processes,
        &HashSet::from([(provider.to_string(), session_id.to_string())]),
        open_files,
        live_claude_session,
    )
    .into_iter()
    .next()
}

fn pane_processes(runtime: &TerminalTabsRuntime) -> Vec<PaneProcess> {
    let mut panes = Vec::new();
    let mut push_pane = |tab: &TerminalTab, pane_id: &str| {
        let Some(process_id) = runtime
            .sessions
            .get(pane_id)
            .and_then(|session| session.process_id)
        else {
            return;
        };
        if !panes
            .iter()
            .any(|pane: &PaneProcess| pane.pane_id == pane_id)
        {
            panes.push(PaneProcess {
                tab_id: tab.id.clone(),
                pane_id: pane_id.to_string(),
                process_id,
            });
        }
    };

    if let Some(active) = runtime
        .tabs
        .iter()
        .find(|tab| tab.id == runtime.active_tab_id)
    {
        push_pane(active, &active.focused_pane_id);
    }
    for tab in &runtime.tabs {
        let mut pane_ids = Vec::new();
        tab.root.pane_ids(&mut pane_ids);
        for pane_id in pane_ids {
            push_pane(tab, &pane_id);
        }
    }
    panes
}

fn matching_tab_ids_in_order(panes: Vec<PaneProcess>, tab_order: &[String]) -> Vec<String> {
    let matching_tabs = panes
        .into_iter()
        .map(|pane| pane.tab_id)
        .collect::<HashSet<_>>();
    tab_order
        .iter()
        .filter(|tab_id| matching_tabs.contains(*tab_id))
        .cloned()
        .collect()
}

pub(crate) fn matching_ai_session_tab_ids(
    state: &TerminalTabsState,
    sessions: &[(String, String)],
) -> Vec<String> {
    if sessions.is_empty() {
        return Vec::new();
    }
    let (panes, tab_order) = {
        let Ok(runtime) = state.runtime.lock() else {
            return Vec::new();
        };
        (
            pane_processes(&runtime),
            runtime
                .tabs
                .iter()
                .map(|tab| tab.id.clone())
                .collect::<Vec<_>>(),
        )
    };
    let Some(processes) = process_list() else {
        return Vec::new();
    };
    let targets = sessions.iter().cloned().collect::<HashSet<_>>();
    let matching_panes = find_matching_ai_panes(
        &panes,
        &processes,
        &targets,
        process_open_files,
        claude_live_session_id,
    );
    matching_tab_ids_in_order(matching_panes, &tab_order)
}

fn focus_existing_ai_session(
    app: &tauri::AppHandle,
    state: &TerminalTabsState,
    provider: &str,
    session_id: &str,
) -> Result<Option<WorkspaceTabsSnapshot>, String> {
    let panes = {
        let runtime = state.runtime.lock().map_err(db_error)?;
        pane_processes(&runtime)
    };
    let Some(processes) = process_list() else {
        return Ok(None);
    };
    let Some(found) = find_matching_ai_pane(
        &panes,
        &processes,
        provider,
        session_id,
        process_open_files,
        claude_live_session_id,
    ) else {
        return Ok(None);
    };

    let (layout, snapshot) = {
        let mut runtime = state.runtime.lock().map_err(db_error)?;
        if !runtime.sessions.contains_key(&found.pane_id) {
            return Ok(None);
        }
        let Some(tab_index) = runtime.tabs.iter().position(|tab| tab.id == found.tab_id) else {
            return Ok(None);
        };
        if !runtime.tabs[tab_index].root.contains_pane(&found.pane_id) {
            return Ok(None);
        }
        runtime.tabs[tab_index].focused_pane_id = found.pane_id;
        runtime.active_tab_id = found.tab_id.clone();
        mark_terminal_tabs_dirty(&mut runtime);
        (
            runtime.tabs[tab_index].layout(),
            snapshot_from_runtime(&runtime),
        )
    };
    apply_active_webview(app, &found.tab_id)?;
    emit_layout(app, &layout);
    emit_snapshot(app, &snapshot);
    persist_terminal_tabs_in_background(app);
    Ok(Some(snapshot))
}

fn show_and_focus_workspace_window(app: &tauri::AppHandle) -> Result<(), String> {
    let window = app
        .get_window("main")
        .ok_or_else(|| "The main window is unavailable.".to_string())?;
    window.show().map_err(db_error)?;
    window.unminimize().map_err(db_error)?;
    window.set_focus().map_err(db_error)
}

#[tauri::command]
pub async fn open_ai_session_terminal(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    monitor: tauri::State<'_, ai_sessions::AiSessionMonitorHandle>,
    provider: String,
    session_id: String,
) -> Result<WorkspaceTabsSnapshot, String> {
    if !ai_session_terminal_label_allowed(webview.label()) {
        return Err("This webview cannot open AI sessions in a terminal.".to_string());
    }
    let command = ai_session_terminal_command(&provider, &session_id)?;
    if matches!(provider.as_str(), "codex" | "claude") {
        if let Some(snapshot) = focus_existing_ai_session(&app, &state, &provider, &session_id)? {
            show_and_focus_workspace_window(&app)?;
            return Ok(snapshot);
        }
    }
    let monitor = monitor.inner().clone();
    let lookup_provider = provider.clone();
    let lookup_session_id = session_id.clone();
    let cwd = tauri::async_runtime::spawn_blocking(move || {
        monitor.latest_session_cwd(&lookup_provider, &lookup_session_id)
    })
    .await
    .map_err(db_error)??;
    let snapshot = create_terminal_tab_inner(&app, &state, true, cwd)?;
    complete_terminal_startup_input_inner(&app, &state, &snapshot.active_tab_id, command)?;
    show_and_focus_workspace_window(&app)?;
    Ok(snapshot)
}

#[tauri::command]
pub fn activate_tab(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
) -> Result<WorkspaceTabsSnapshot, String> {
    validate_management_caller(&webview)?;
    let snapshot = {
        let mut runtime = state.runtime.lock().map_err(db_error)?;
        activate_runtime_tab(&mut runtime, &tab_id)?;
        snapshot_from_runtime(&runtime)
    };
    apply_active_webview(&app, &tab_id)?;
    emit_snapshot(&app, &snapshot);
    Ok(snapshot)
}

fn activate_runtime_tab(runtime: &mut TerminalTabsRuntime, tab_id: &str) -> Result<(), String> {
    if tab_id != MAIN_TAB_ID {
        ensure_terminal_enabled(runtime)?;
    }
    if tab_id != MAIN_TAB_ID && !runtime.tabs.iter().any(|tab| tab.id == tab_id) {
        return Err("Unknown workspace tab.".to_string());
    }
    runtime.active_tab_id = tab_id.to_string();
    Ok(())
}

#[tauri::command]
pub fn reorder_tabs(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_ids: Vec<String>,
) -> Result<WorkspaceTabsSnapshot, String> {
    validate_management_caller(&webview)?;
    let snapshot = {
        let mut runtime = state.runtime.lock().map_err(db_error)?;
        reorder_runtime_tabs(&mut runtime, &tab_ids)?;
        mark_terminal_tabs_dirty(&mut runtime);
        snapshot_from_runtime(&runtime)
    };
    emit_snapshot(&app, &snapshot);
    persist_terminal_tabs_in_background(&app);
    Ok(snapshot)
}

fn reorder_runtime_tabs(
    runtime: &mut TerminalTabsRuntime,
    tab_ids: &[String],
) -> Result<(), String> {
    let current_ids = runtime
        .tabs
        .iter()
        .map(|tab| tab.id.clone())
        .collect::<HashSet<_>>();
    let requested_ids = tab_ids.iter().cloned().collect::<HashSet<_>>();
    if tab_ids.len() != runtime.tabs.len()
        || requested_ids.len() != tab_ids.len()
        || requested_ids != current_ids
    {
        return Err("Tab order must contain every terminal tab exactly once.".to_string());
    }
    let mut by_id = runtime
        .tabs
        .drain(..)
        .map(|tab| (tab.id.clone(), tab))
        .collect::<HashMap<_, _>>();
    runtime.tabs = tab_ids.iter().filter_map(|id| by_id.remove(id)).collect();
    Ok(())
}

fn terminate_session(runtime: &mut TerminalTabsRuntime, pane_id: &str) {
    if let Some(mut session) = runtime.sessions.remove(pane_id) {
        let _ = session.killer.kill();
    }
}

fn terminate_tab_sessions(runtime: &mut TerminalTabsRuntime, tab_id: &str) {
    let mut pane_ids = Vec::new();
    if let Some(tab) = runtime.tabs.iter().find(|tab| tab.id == tab_id) {
        tab.root.pane_ids(&mut pane_ids);
    }
    for pane_id in pane_ids {
        terminate_session(runtime, &pane_id);
        runtime.pending_input.remove(&pane_id);
    }
}

fn close_terminal_tab_inner(
    app: &tauri::AppHandle,
    state: &TerminalTabsState,
    tab_id: &str,
) -> Result<WorkspaceTabsSnapshot, String> {
    if tab_id == MAIN_TAB_ID {
        return Err("The Main tab cannot be closed.".to_string());
    }
    let (next_active, snapshot) = {
        let mut runtime = state.runtime.lock().map_err(db_error)?;
        let index = runtime
            .tabs
            .iter()
            .position(|tab| tab.id == tab_id)
            .ok_or_else(|| "Unknown terminal tab.".to_string())?;
        terminate_tab_sessions(&mut runtime, tab_id);
        runtime.startup_input_gates.remove(tab_id);
        runtime.tabs.remove(index);
        if runtime.active_tab_id == tab_id {
            runtime.active_tab_id = active_after_close(&runtime.tabs, index);
        }
        mark_terminal_tabs_dirty(&mut runtime);
        (
            runtime.active_tab_id.clone(),
            snapshot_from_runtime(&runtime),
        )
    };
    apply_active_webview(app, &next_active)?;
    emit_snapshot(app, &snapshot);
    persist_terminal_tabs_in_background(app);
    Ok(snapshot)
}

fn close_terminal_pane_inner(
    app: &tauri::AppHandle,
    state: &TerminalTabsState,
    tab_id: &str,
    pane_id: &str,
) -> Result<WorkspaceTabsSnapshot, String> {
    let close_tab = {
        let runtime = state.runtime.lock().map_err(db_error)?;
        let tab = runtime
            .tabs
            .iter()
            .find(|tab| tab.id == tab_id)
            .ok_or_else(|| "Unknown terminal tab.".to_string())?;
        if !tab.root.contains_pane(pane_id) {
            return Err("Unknown terminal pane.".to_string());
        }
        tab.root.pane_count() == 1
    };
    if close_tab {
        return close_terminal_tab_inner(app, state, tab_id);
    }

    let (layout, snapshot) = {
        let mut runtime = state.runtime.lock().map_err(db_error)?;
        terminate_session(&mut runtime, pane_id);
        runtime.pending_input.remove(pane_id);
        let tab = runtime
            .tabs
            .iter_mut()
            .find(|tab| tab.id == tab_id)
            .ok_or_else(|| "Unknown terminal tab.".to_string())?;
        let root = tab.root.clone();
        let (next_root, next_focus) = root.remove_pane(pane_id);
        tab.root = next_root
            .ok_or_else(|| "Cannot remove the final pane without closing its tab.".to_string())?;
        tab.focused_pane_id = next_focus.unwrap_or_else(|| tab.root.first_pane_id().to_string());
        let layout = tab.layout();
        mark_terminal_tabs_dirty(&mut runtime);
        (layout, snapshot_from_runtime(&runtime))
    };
    emit_layout(app, &layout);
    emit_snapshot(app, &snapshot);
    persist_terminal_tabs_in_background(app);
    Ok(snapshot)
}

#[cfg(target_os = "macos")]
pub fn close_active_terminal(app: &tauri::AppHandle) -> Result<(), String> {
    let state = app.state::<TerminalTabsState>();
    let target = {
        let runtime = state.runtime.lock().map_err(db_error)?;
        if runtime.active_tab_id == MAIN_TAB_ID {
            None
        } else {
            runtime
                .tabs
                .iter()
                .find(|tab| tab.id == runtime.active_tab_id)
                .map(|tab| (tab.id.clone(), tab.focused_pane_id.clone()))
        }
    };
    if let Some((tab_id, pane_id)) = target {
        close_terminal_pane_inner(app, state.inner(), &tab_id, &pane_id)?;
    }
    Ok(())
}

#[tauri::command]
pub fn close_active_terminal_pane(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
) -> Result<WorkspaceTabsSnapshot, String> {
    validate_management_caller(&webview)?;
    let target = {
        let runtime = state.runtime.lock().map_err(db_error)?;
        if runtime.active_tab_id == MAIN_TAB_ID {
            None
        } else {
            runtime
                .tabs
                .iter()
                .find(|tab| tab.id == runtime.active_tab_id)
                .map(|tab| (tab.id.clone(), tab.focused_pane_id.clone()))
        }
    };
    match target {
        Some((tab_id, pane_id)) => {
            close_terminal_pane_inner(&app, state.inner(), &tab_id, &pane_id)
        }
        None => state.snapshot(),
    }
}

#[tauri::command]
pub fn close_terminal_tab(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
) -> Result<WorkspaceTabsSnapshot, String> {
    validate_management_caller(&webview)?;
    close_terminal_tab_inner(&app, state.inner(), &tab_id)
}

#[tauri::command]
pub fn close_terminal_pane(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
    pane_id: String,
) -> Result<WorkspaceTabsSnapshot, String> {
    validate_terminal_caller(&webview, &tab_id)?;
    close_terminal_pane_inner(&app, state.inner(), &tab_id, &pane_id)
}

fn active_after_close(remaining_tabs: &[TerminalTab], removed_index: usize) -> String {
    if removed_index > 0 {
        remaining_tabs[removed_index - 1].id.clone()
    } else {
        MAIN_TAB_ID.to_string()
    }
}

fn parse_split_axis(axis: &str) -> Result<SplitAxis, String> {
    match axis {
        "columns" => Ok(SplitAxis::Columns),
        "rows" => Ok(SplitAxis::Rows),
        _ => Err("Split axis must be columns or rows.".to_string()),
    }
}

fn parse_pane_position(position: &str) -> Result<(SplitAxis, bool), String> {
    match position {
        "left" => Ok((SplitAxis::Columns, true)),
        "right" => Ok((SplitAxis::Columns, false)),
        "top" => Ok((SplitAxis::Rows, true)),
        "bottom" => Ok((SplitAxis::Rows, false)),
        _ => Err("Pane position must be left, right, top, or bottom.".to_string()),
    }
}

#[cfg(target_os = "macos")]
fn parse_lsof_cwd(output: &str) -> Option<PathBuf> {
    output
        .lines()
        .find_map(|line| line.strip_prefix('n'))
        .map(PathBuf::from)
        .filter(|path| path.is_absolute() && path.is_dir())
}

#[cfg(target_os = "macos")]
fn process_cwd(process_id: u32) -> Option<PathBuf> {
    let process_id = process_id.to_string();
    let output = std::process::Command::new("/usr/sbin/lsof")
        .args(["-a", "-p", process_id.as_str(), "-d", "cwd", "-Fn"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_lsof_cwd(&String::from_utf8_lossy(&output.stdout))
}

#[cfg(target_os = "linux")]
fn process_cwd(process_id: u32) -> Option<PathBuf> {
    std::fs::read_link(format!("/proc/{process_id}/cwd"))
        .ok()
        .filter(|path| path.is_absolute() && path.is_dir())
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn process_cwd(_process_id: u32) -> Option<PathBuf> {
    None
}

#[tauri::command]
pub fn split_active_terminal(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    axis: String,
) -> Result<Option<TerminalLayout>, String> {
    validate_management_caller(&webview)?;
    let axis = parse_split_axis(&axis)?;
    let result = {
        let mut runtime = state.runtime.lock().map_err(db_error)?;
        ensure_terminal_enabled(&runtime)?;
        if runtime.active_tab_id == MAIN_TAB_ID {
            None
        } else {
            let new_pane_directory = runtime.new_pane_directory.clone();
            let active_id = runtime.active_tab_id.clone();
            let focused_pane_id = runtime
                .tabs
                .iter()
                .find(|tab| tab.id == active_id)
                .ok_or_else(|| "Unknown active terminal tab.".to_string())?
                .focused_pane_id
                .clone();
            let live_directory = runtime
                .sessions
                .get(&focused_pane_id)
                .and_then(|session| session.process_id)
                .and_then(process_cwd)
                .map(|path| path.to_string_lossy().into_owned());
            let tab = runtime
                .tabs
                .iter_mut()
                .find(|tab| tab.id == active_id)
                .ok_or_else(|| "Unknown active terminal tab.".to_string())?;
            let current_directory = match tab.focused_pane() {
                PaneNode::Pane { cwd, .. } => cwd.clone(),
                PaneNode::Split { .. } => None,
            };
            let inherited_directory = live_directory.or(current_directory);
            if let Some(PaneNode::Pane { cwd, .. }) = tab.root.find_pane_mut(&focused_pane_id) {
                *cwd = inherited_directory.clone();
            }
            let cwd = new_pane_directory.clone().or(inherited_directory);
            let new_pane_id = super::new_id("terminal_pane");
            let replaced = tab.root.replace_pane_with_split(
                &focused_pane_id,
                super::new_id("terminal_split"),
                axis,
                PaneNode::pane(new_pane_id.clone(), DEFAULT_TERMINAL_TITLE, cwd),
            );
            if !replaced {
                return Err("The focused terminal pane no longer exists.".to_string());
            }
            tab.focused_pane_id = new_pane_id;
            let layout = tab.layout();
            mark_terminal_tabs_dirty(&mut runtime);
            Some((layout, snapshot_from_runtime(&runtime)))
        }
    };
    if let Some((layout, snapshot)) = result {
        emit_layout(&app, &layout);
        emit_snapshot(&app, &snapshot);
        persist_terminal_tabs_in_background(&app);
        Ok(Some(layout))
    } else {
        Ok(None)
    }
}

#[tauri::command]
pub fn focus_terminal_pane(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
    pane_id: String,
) -> Result<TerminalLayout, String> {
    validate_terminal_caller(&webview, &tab_id)?;
    let (layout, snapshot) = {
        let mut runtime = state.runtime.lock().map_err(db_error)?;
        validate_pane(&runtime, &tab_id, &pane_id)?;
        let tab = runtime
            .tabs
            .iter_mut()
            .find(|tab| tab.id == tab_id)
            .unwrap();
        tab.focused_pane_id = pane_id;
        let layout = tab.layout();
        mark_terminal_tabs_dirty(&mut runtime);
        (layout, snapshot_from_runtime(&runtime))
    };
    emit_layout(&app, &layout);
    emit_snapshot(&app, &snapshot);
    persist_terminal_tabs_in_background(&app);
    Ok(layout)
}

#[tauri::command]
pub fn resize_terminal_split(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
    split_id: String,
    ratio: f64,
) -> Result<TerminalLayout, String> {
    validate_terminal_caller(&webview, &tab_id)?;
    if !ratio.is_finite() {
        return Err("Split ratio must be finite.".to_string());
    }
    let layout = {
        let mut runtime = state.runtime.lock().map_err(db_error)?;
        let tab = runtime
            .tabs
            .iter_mut()
            .find(|tab| tab.id == tab_id)
            .ok_or_else(|| "Unknown terminal tab.".to_string())?;
        let split = tab
            .root
            .find_split_mut(&split_id)
            .ok_or_else(|| "Unknown terminal split.".to_string())?;
        let PaneNode::Split { ratio: stored, .. } = split else {
            unreachable!()
        };
        *stored = ratio.clamp(0.1, 0.9);
        let layout = tab.layout();
        mark_terminal_tabs_dirty(&mut runtime);
        layout
    };
    emit_layout(&app, &layout);
    persist_terminal_tabs_in_background(&app);
    Ok(layout)
}

#[tauri::command]
pub fn move_terminal_pane(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
    pane_id: String,
    target_pane_id: String,
    position: String,
) -> Result<TerminalLayout, String> {
    validate_terminal_caller(&webview, &tab_id)?;
    let (axis, insert_first) = parse_pane_position(&position)?;
    let (layout, snapshot) = {
        let mut runtime = state.runtime.lock().map_err(db_error)?;
        let tab = runtime
            .tabs
            .iter_mut()
            .find(|tab| tab.id == tab_id)
            .ok_or_else(|| "Unknown terminal tab.".to_string())?;
        tab.root.move_pane(
            &pane_id,
            &target_pane_id,
            super::new_id("terminal_split"),
            axis,
            insert_first,
        )?;
        tab.focused_pane_id = pane_id;
        let layout = tab.layout();
        mark_terminal_tabs_dirty(&mut runtime);
        (layout, snapshot_from_runtime(&runtime))
    };
    emit_layout(&app, &layout);
    emit_snapshot(&app, &snapshot);
    persist_terminal_tabs_in_background(&app);
    Ok(layout)
}

fn configure_terminal_environment(command: &mut CommandBuilder) {
    #[cfg(target_os = "macos")]
    configure_terminal_locale(command);

    // A terminal shell must not inherit command precedence or terminal identity
    // from whichever terminal or IDE launched the desktop app. Start Unix
    // shells from a stable system path and let their startup files add user
    // package managers and tools. Without SHELL, portable-pty resolves the
    // account's configured login shell from the OS user database.
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        command.env("PATH", TERMINAL_BASE_PATH);
        command.env_remove("SHELL");

        for variable in [
            "TERM_PROGRAM",
            "TERM_PROGRAM_VERSION",
            "TERM_SESSION_ID",
            "COLORFGBG",
            "LC_TERMINAL",
            "LC_TERMINAL_VERSION",
            "ITERM_SESSION_ID",
            "ITERM_PROFILE",
        ] {
            command.env_remove(variable);
        }
    }

    // The desktop app can be launched from a non-interactive parent that opts
    // out of color globally. A PTY is interactive, so do not pass those
    // suppression flags through to terminal applications.
    command.env_remove("NO_COLOR");
    command.env_remove("CLICOLOR");
    command.env_remove("CLICOLOR_FORCE");
    command.env_remove("FORCE_COLOR");
    command.env("TERM", "xterm-256color");
    command.env("COLORTERM", "truecolor");
}

#[cfg(target_os = "macos")]
fn configure_terminal_locale(command: &mut CommandBuilder) {
    // Finder launches need not inherit a locale. pbcopy then interprets UTF-8
    // from CLI apps as legacy text (e.g. ─ becomes ‚îÄ). Match the terminal's
    // UTF-8 encoding at the effective character-locale level, respecting the
    // LC_ALL > LC_CTYPE > LANG precedence and preserving existing UTF-8 locales.
    let variable = ["LC_ALL", "LC_CTYPE", "LANG"]
        .into_iter()
        .find(|key| command.get_env(key).is_some_and(|value| !value.is_empty()))
        .unwrap_or("LANG");
    let utf8 = command
        .get_env(variable)
        .and_then(|value| value.to_str())
        .is_some_and(|value| {
            let locale = value.split('@').next().unwrap_or(value);
            let locale = locale.to_ascii_lowercase();
            locale.ends_with(".utf-8") || (variable == "LC_CTYPE" && locale == "utf-8")
        });
    if !utf8 {
        command.env(variable, "en_US.UTF-8");
    }
}

fn normalize_terminal_directory(
    home: &Path,
    value: Option<String>,
) -> Result<Option<String>, String> {
    let Some(value) = value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
    else {
        return Ok(None);
    };
    let path = if value == "~" {
        home.to_path_buf()
    } else if let Some(relative) = value.strip_prefix("~/") {
        home.join(relative)
    } else {
        PathBuf::from(&value)
    };
    if !path.is_absolute() || !path.is_dir() {
        return Err(format!(
            "Terminal start directory must be an existing absolute directory: {value}"
        ));
    }
    Ok(Some(path.to_string_lossy().into_owned()))
}

fn inactive_pane_opacity(db: &SqliteConnection) -> f64 {
    get_app_setting(db, INACTIVE_PANE_OPACITY_SETTING_KEY)
        .ok()
        .flatten()
        .and_then(|value| value.parse::<f64>().ok())
        .filter(|value| value.is_finite())
        .map(|value| value.clamp(0.2, 0.95))
        .unwrap_or(DEFAULT_INACTIVE_PANE_OPACITY)
}

fn close_terminals_on_app_exit(db: &SqliteConnection) -> bool {
    get_app_setting(db, CLOSE_TERMINALS_ON_APP_EXIT_SETTING_KEY)
        .ok()
        .flatten()
        .is_some_and(|value| value == "true")
}

fn show_project_icons(db: &SqliteConnection) -> bool {
    get_app_setting(db, SHOW_PROJECT_ICONS_SETTING_KEY)
        .ok()
        .flatten()
        .as_deref()
        != Some("false")
}

fn copy_on_selection(db: &SqliteConnection) -> bool {
    match get_app_setting(db, COPY_ON_SELECTION_SETTING_KEY)
        .ok()
        .flatten()
        .as_deref()
    {
        Some("false") => false,
        Some("true") | None => true,
        Some(_) => true,
    }
}

fn font_style_label(weight: u16, italic: bool) -> String {
    let weight_label = match weight {
        100 => "Thin".to_string(),
        200 => "Extra Light".to_string(),
        300 => "Light".to_string(),
        400 => "Regular".to_string(),
        500 => "Medium".to_string(),
        600 => "Semi Bold".to_string(),
        700 => "Bold".to_string(),
        800 => "Extra Bold".to_string(),
        900 => "Black".to_string(),
        value => format!("Weight {value}"),
    };
    if italic {
        if weight == DEFAULT_FONT_WEIGHT {
            "Italic".to_string()
        } else {
            format!("{weight_label} Italic")
        }
    } else {
        weight_label
    }
}

fn font_catalog_from_candidates(
    candidates: impl IntoIterator<Item = FontFaceCandidate>,
) -> Vec<TerminalFontFamily> {
    let mut families: BTreeMap<String, (String, BTreeMap<(u16, bool), TerminalFontStyle>)> =
        BTreeMap::new();
    for candidate in candidates {
        if !candidate.monospaced || candidate.family.trim().is_empty() {
            continue;
        }
        let family = candidate.family.trim().to_string();
        let weight = candidate.weight.clamp(100, 900);
        let family_entry = families
            .entry(family.to_lowercase())
            .or_insert_with(|| (family, BTreeMap::new()));
        family_entry
            .1
            .entry((weight, candidate.italic))
            .or_insert_with(|| TerminalFontStyle {
                id: format!(
                    "{weight}-{}",
                    if candidate.italic { "italic" } else { "normal" }
                ),
                label: font_style_label(weight, candidate.italic),
                weight,
                italic: candidate.italic,
                postscript_name: candidate.postscript_name,
            });
    }

    families
        .into_values()
        .map(|(family, styles)| {
            let mut styles = styles.into_values().collect::<Vec<_>>();
            styles.sort_by_key(|style| {
                (
                    !(style.weight == DEFAULT_FONT_WEIGHT && !style.italic),
                    style.weight,
                    style.italic,
                )
            });
            TerminalFontFamily { family, styles }
        })
        .collect()
}

fn load_terminal_font_catalog() -> Vec<TerminalFontFamily> {
    let mut database = fontdb::Database::new();
    database.load_system_fonts();
    font_catalog_from_candidates(database.faces().filter_map(|face| {
        let family = face.families.first()?.0.clone();
        Some(FontFaceCandidate {
            family,
            postscript_name: face.post_script_name.clone(),
            weight: face.weight.0,
            italic: matches!(face.style, fontdb::Style::Italic | fontdb::Style::Oblique),
            monospaced: face.monospaced,
        })
    }))
}

fn terminal_font_catalog() -> &'static [TerminalFontFamily] {
    TERMINAL_FONT_CATALOG
        .get_or_init(load_terminal_font_catalog)
        .as_slice()
}

fn catalog_family<'a>(
    catalog: &'a [TerminalFontFamily],
    requested: &str,
) -> Option<&'a TerminalFontFamily> {
    catalog
        .iter()
        .find(|entry| entry.family.eq_ignore_ascii_case(requested.trim()))
}

fn fallback_font_family(catalog: &[TerminalFontFamily]) -> Option<&TerminalFontFamily> {
    PREFERRED_FONT_FAMILIES
        .iter()
        .find_map(|preferred| catalog_family(catalog, preferred))
        .or_else(|| catalog.first())
}

fn resolve_font_selection(
    catalog: &[TerminalFontFamily],
    requested_family: Option<&str>,
    requested_weight: Option<u16>,
    requested_style: Option<&str>,
) -> (String, Option<String>, u16, String) {
    if catalog.is_empty() {
        return (
            requested_family
                .filter(|value| !value.trim().is_empty())
                .unwrap_or(DEFAULT_FONT_FAMILY)
                .to_string(),
            None,
            requested_weight
                .unwrap_or(DEFAULT_FONT_WEIGHT)
                .clamp(100, 900),
            if requested_style == Some("italic") {
                "italic"
            } else {
                DEFAULT_FONT_STYLE
            }
            .to_string(),
        );
    }

    let family = requested_family
        .into_iter()
        .flat_map(|value| value.split(','))
        .map(|value| value.trim().trim_matches(['\'', '"']))
        .find_map(|candidate| catalog_family(catalog, candidate))
        .or_else(|| fallback_font_family(catalog))
        .expect("non-empty font catalog must have a fallback");
    let requested_italic = requested_style == Some("italic");
    let style = family
        .styles
        .iter()
        .find(|style| {
            style.weight == requested_weight.unwrap_or(DEFAULT_FONT_WEIGHT)
                && style.italic == requested_italic
        })
        .or_else(|| {
            family
                .styles
                .iter()
                .find(|style| style.weight == DEFAULT_FONT_WEIGHT && !style.italic)
        })
        .or_else(|| family.styles.first())
        .expect("font families must contain at least one style");
    (
        family.family.clone(),
        Some(style.postscript_name.clone()),
        style.weight,
        if style.italic { "italic" } else { "normal" }.to_string(),
    )
}

fn validate_font_selection(
    catalog: &[TerminalFontFamily],
    requested_family: &str,
    requested_weight: u16,
    requested_style: &str,
) -> Result<(String, Option<String>, u16, String), String> {
    if requested_style != "normal" && requested_style != "italic" {
        return Err("Terminal font style must be normal or italic.".to_string());
    }
    let family = catalog_family(catalog, requested_family).ok_or_else(|| {
        "The selected terminal font is not an installed monospaced font.".to_string()
    })?;
    let selected_style = family
        .styles
        .iter()
        .find(|style| {
            style.weight == requested_weight && style.italic == (requested_style == "italic")
        })
        .ok_or_else(|| "The selected terminal font style is not installed.".to_string())?;
    Ok((
        family.family.clone(),
        Some(selected_style.postscript_name.clone()),
        selected_style.weight,
        if selected_style.italic {
            "italic"
        } else {
            "normal"
        }
        .to_string(),
    ))
}

fn terminal_number_setting(
    db: &SqliteConnection,
    key: &str,
    default: f64,
    min: f64,
    max: f64,
) -> f64 {
    get_app_setting(db, key)
        .ok()
        .flatten()
        .and_then(|value| value.parse::<f64>().ok())
        .filter(|value| value.is_finite())
        .map(|value| value.clamp(min, max))
        .unwrap_or(default)
}

fn terminal_percentage_setting(db: &SqliteConnection, key: &str, default: f64) -> f64 {
    get_app_setting(db, key)
        .ok()
        .flatten()
        .and_then(|value| value.parse::<f64>().ok())
        .filter(|value| value.is_finite())
        .map(|value| if value <= 2.0 { value * 100.0 } else { value })
        .map(|value| value.clamp(100.0, 200.0).round())
        .unwrap_or(default)
}

fn terminal_line_height(db: &SqliteConnection) -> f64 {
    terminal_percentage_setting(db, LINE_HEIGHT_SETTING_KEY, DEFAULT_LINE_HEIGHT)
}

fn terminal_horizontal_spacing(db: &SqliteConnection) -> f64 {
    terminal_percentage_setting(
        db,
        HORIZONTAL_SPACING_SETTING_KEY,
        DEFAULT_HORIZONTAL_SPACING,
    )
}

fn terminal_scrollback_lines(db: &SqliteConnection) -> u32 {
    get_app_setting(db, SCROLLBACK_LINES_SETTING_KEY)
        .ok()
        .flatten()
        .and_then(|value| value.parse::<i64>().ok())
        .map(|value| value.clamp(0, MAX_SCROLLBACK_LINES as i64) as u32)
        .unwrap_or(DEFAULT_SCROLLBACK_LINES)
}

#[tauri::command]
pub fn list_terminal_fonts() -> Vec<TerminalFontFamily> {
    terminal_font_catalog().to_vec()
}

fn terminal_shortcut_signature(shortcut: &str) -> Option<String> {
    let mut control = false;
    let mut alt = false;
    let mut shift = false;
    let mut meta = false;
    let mut primary = false;
    let mut code = None;
    for token in shortcut
        .split('+')
        .map(str::trim)
        .filter(|token| !token.is_empty())
    {
        match token.to_ascii_lowercase().as_str() {
            "control" | "ctrl" => control = true,
            "alt" | "option" => alt = true,
            "shift" => shift = true,
            "super" | "command" | "cmd" => meta = true,
            "commandorcontrol" | "commandorctrl" | "cmdorcontrol" | "cmdorctrl" => primary = true,
            _ if code.is_none() => code = Some(token.to_ascii_lowercase()),
            _ => return None,
        }
    }
    let code = code?;
    if !control && !alt && !meta && !primary {
        return None;
    }
    #[cfg(target_os = "macos")]
    {
        meta |= primary;
    }
    #[cfg(not(target_os = "macos"))]
    {
        control |= primary;
    }
    Some(format!(
        "{}{}{}{}:{code}",
        u8::from(control),
        u8::from(alt),
        u8::from(shift),
        u8::from(meta)
    ))
}

fn terminal_shortcut_entries(shortcuts: &TerminalShortcuts) -> [(&'static str, &str); 11] {
    [
        ("Quickstart", &shortcuts.quickstart),
        ("Split pane right", &shortcuts.split_columns),
        ("Split pane down", &shortcuts.split_rows),
        ("Search terminal output", &shortcuts.search),
        ("Clear terminal", &shortcuts.clear),
        ("Increase font size", &shortcuts.zoom_in),
        ("Decrease font size", &shortcuts.zoom_out),
        ("Focus pane left", &shortcuts.focus_pane_left),
        ("Focus pane right", &shortcuts.focus_pane_right),
        ("Focus pane up", &shortcuts.focus_pane_up),
        ("Focus pane down", &shortcuts.focus_pane_down),
    ]
}

fn validate_terminal_shortcuts(shortcuts: &TerminalShortcuts) -> Result<(), String> {
    let mut seen = HashMap::new();
    for (label, shortcut) in terminal_shortcut_entries(shortcuts) {
        let signature = terminal_shortcut_signature(shortcut)
            .ok_or_else(|| format!("Invalid shortcut for {label}."))?;
        if let Some(other) = seen.insert(signature, label) {
            return Err(format!("{label} uses the same shortcut as {other}."));
        }
    }

    let reserved =
        ["KeyT", "KeyW"]
            .into_iter()
            .map(|code| terminal_shortcut_signature(&format!("CommandOrControl+{code}")))
            .chain((0..=9).map(|number| {
                terminal_shortcut_signature(&format!("CommandOrControl+Digit{number}"))
            }))
            .flatten()
            .collect::<HashSet<_>>();
    for (label, shortcut) in terminal_shortcut_entries(shortcuts) {
        if terminal_shortcut_signature(shortcut).is_some_and(|value| reserved.contains(&value)) {
            return Err(format!(
                "{label} cannot replace Cmd/Ctrl+T, Cmd/Ctrl+W, or Cmd/Ctrl+0–9."
            ));
        }
    }
    Ok(())
}

fn terminal_shortcuts(db: &SqliteConnection) -> TerminalShortcuts {
    let defaults = TerminalShortcuts::default();
    let Ok(Some(stored)) = get_app_setting(db, SHORTCUTS_SETTING_KEY) else {
        return defaults;
    };
    let Ok(serde_json::Value::Object(values)) = serde_json::from_str(&stored) else {
        return defaults;
    };
    let valid_or = |key: &str, fallback: &str| {
        values
            .get(key)
            .and_then(serde_json::Value::as_str)
            .filter(|value| terminal_shortcut_signature(value).is_some())
            .unwrap_or(fallback)
            .to_string()
    };
    let mut shortcuts = TerminalShortcuts {
        quickstart: valid_or("quickstart", &defaults.quickstart),
        split_columns: valid_or("splitColumns", &defaults.split_columns),
        split_rows: valid_or("splitRows", &defaults.split_rows),
        search: valid_or("search", &defaults.search),
        clear: valid_or("clear", &defaults.clear),
        zoom_in: valid_or("zoomIn", &defaults.zoom_in),
        zoom_out: valid_or("zoomOut", &defaults.zoom_out),
        focus_pane_left: valid_or("focusPaneLeft", &defaults.focus_pane_left),
        focus_pane_right: valid_or("focusPaneRight", &defaults.focus_pane_right),
        focus_pane_up: valid_or("focusPaneUp", &defaults.focus_pane_up),
        focus_pane_down: valid_or("focusPaneDown", &defaults.focus_pane_down),
    };
    // Preserve legacy assignments to Cmd/Ctrl+S when introducing the new action.
    if !values.contains_key("quickstart") {
        let used: HashSet<_> = terminal_shortcut_entries(&shortcuts)
            .into_iter()
            .skip(1)
            .filter_map(|(_, shortcut)| terminal_shortcut_signature(shortcut))
            .collect();
        if terminal_shortcut_signature(&shortcuts.quickstart)
            .is_some_and(|value| used.contains(&value))
        {
            shortcuts.quickstart = std::iter::once("CommandOrControl+Shift+KeyS".to_string())
                .chain((1..=12).map(|number| format!("CommandOrControl+Alt+Shift+F{number}")))
                .find(|shortcut| {
                    terminal_shortcut_signature(shortcut)
                        .is_some_and(|value| !used.contains(&value))
                })
                .unwrap_or_else(|| defaults.quickstart.clone());
        }
    }
    validate_terminal_shortcuts(&shortcuts).map_or(defaults, |_| shortcuts)
}

fn detect_terminal_shell_from_path(shell_path: Option<&str>) -> DetectedTerminalShell {
    let shell_path = shell_path
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned);
    let shell = shell_path.as_deref().and_then(|path| {
        Path::new(path)
            .file_name()
            .and_then(|name| name.to_str())
            .map(|name| name.trim_start_matches('-').to_ascii_lowercase())
    });
    let kind = match shell.as_deref() {
        Some("fish") => Some(TerminalShellKind::Fish),
        Some("zsh") => Some(TerminalShellKind::Zsh),
        Some("bash") => Some(TerminalShellKind::Bash),
        _ => None,
    };
    DetectedTerminalShell {
        kind,
        shell,
        shell_path,
    }
}

fn detected_login_shell() -> DetectedTerminalShell {
    detect_terminal_shell_from_path(env::var("SHELL").ok().as_deref())
}

fn shell_integration_snippet(kind: TerminalShellKind) -> &'static str {
    match kind {
        TerminalShellKind::Fish => {
            r#"# Station Shift+Enter integration
# Installed by Station. Remove from Station settings to uninstall.
bind \e\[13\;2u insert-line-under
bind -M insert \e\[13\;2u insert-line-under 2>/dev/null
"#
        }
        TerminalShellKind::Zsh => {
            r#"# Station Shift+Enter integration
# Installed by Station. Remove from Station settings to uninstall.
station_shift_enter_newline() {
  LBUFFER+=$'\n'
}
zle -N station_shift_enter_newline
bindkey $'\e[13;2u' station_shift_enter_newline
bindkey -M emacs $'\e[13;2u' station_shift_enter_newline 2>/dev/null
bindkey -M viins $'\e[13;2u' station_shift_enter_newline 2>/dev/null
"#
        }
        TerminalShellKind::Bash => {
            r#"# Station Shift+Enter integration
# Installed by Station. Remove from Station settings to uninstall.
__station_shift_enter_newline() {
  READLINE_LINE="${READLINE_LINE:0:READLINE_POINT}"$'\n'"${READLINE_LINE:READLINE_POINT}"
  READLINE_POINT=$((READLINE_POINT + 1))
}
bind -x '"\e[13;2u": __station_shift_enter_newline'
"#
        }
    }
}

fn managed_source_block(kind: TerminalShellKind) -> Option<String> {
    let extension = match kind {
        TerminalShellKind::Zsh => "zsh",
        TerminalShellKind::Bash => "bash",
        TerminalShellKind::Fish => return None,
    };
    Some(format!(
        "{STATION_SHIFT_ENTER_BEGIN}\n[ -r \"$HOME/.config/station/shell-integration.{extension}\" ] && . \"$HOME/.config/station/shell-integration.{extension}\"\n{STATION_SHIFT_ENTER_END}\n"
    ))
}

fn shell_integration_target_path(home: &Path, kind: TerminalShellKind) -> PathBuf {
    home.join(kind.integration_relative_path())
}

fn shell_integration_startup_path(home: &Path, kind: TerminalShellKind) -> Option<PathBuf> {
    kind.startup_relative_path()
        .map(|relative| home.join(relative))
}

fn contains_managed_source_block(contents: &str) -> bool {
    contents.contains(STATION_SHIFT_ENTER_BEGIN) && contents.contains(STATION_SHIFT_ENTER_END)
}

fn managed_block_range(contents: &str) -> Result<Option<(usize, usize)>, String> {
    let begin = contents.find(STATION_SHIFT_ENTER_BEGIN);
    let end = contents.find(STATION_SHIFT_ENTER_END);
    match (begin, end) {
        (None, None) => Ok(None),
        (Some(begin), Some(end)) if begin <= end => {
            let mut range_end = end + STATION_SHIFT_ENTER_END.len();
            if contents[range_end..].starts_with('\n') {
                range_end += 1;
            }
            Ok(Some((begin, range_end)))
        }
        _ => Err(
            "The shell startup file contains a partial Station Shift+Enter block. Remove that block manually and retry."
                .to_string(),
        ),
    }
}

fn install_managed_source_block(contents: &str, block: &str) -> Result<String, String> {
    if let Some((start, end)) = managed_block_range(contents)? {
        let mut next = String::with_capacity(contents.len() - (end - start) + block.len());
        next.push_str(&contents[..start]);
        next.push_str(block);
        next.push_str(&contents[end..]);
        return Ok(next);
    }

    let mut next = contents.to_string();
    if !next.is_empty() && !next.ends_with('\n') {
        next.push('\n');
    }
    if !next.is_empty() {
        next.push('\n');
    }
    next.push_str(block);
    Ok(next)
}

fn uninstall_managed_source_block(contents: &str) -> Result<String, String> {
    if let Some((start, end)) = managed_block_range(contents)? {
        let mut next = String::with_capacity(contents.len() - (end - start));
        next.push_str(&contents[..start]);
        next.push_str(&contents[end..]);
        return Ok(next);
    }
    Ok(contents.to_string())
}

fn read_optional_utf8_file(path: &Path, file_label: &str) -> Result<Option<String>, String> {
    match fs::read(path) {
        Ok(bytes) => String::from_utf8(bytes).map(Some).map_err(|_| {
            format!("{file_label} is not valid UTF-8, so Station did not rewrite it.")
        }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("Could not read {}: {error}", path.display())),
    }
}

fn write_utf8_file(path: &Path, contents: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|error| format!("Could not create {}: {error}", parent.display()))?;
    }
    fs::write(path, contents)
        .map_err(|error| format!("Could not write {}: {error}", path.display()))
}

fn remove_managed_file(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("Could not remove {}: {error}", path.display())),
    }
}

fn terminal_shell_integration_status_for_home(
    home: &Path,
    detected: DetectedTerminalShell,
) -> Result<TerminalShellIntegrationStatus, String> {
    let Some(kind) = detected.kind else {
        let shell = detected.shell.clone();
        return Ok(TerminalShellIntegrationStatus {
            shell,
            shell_path: detected.shell_path,
            supported: false,
            target_config_path: None,
            startup_file_path: None,
            installed: false,
            managed_file_installed: false,
            source_block_installed: false,
            message: match detected.shell {
                Some(shell) => {
                    format!("Shift+Enter shell integration is not available for {shell}.")
                }
                None => {
                    "Could not detect a login shell for Shift+Enter shell integration.".to_string()
                }
            },
        });
    };

    let target_config_path = shell_integration_target_path(home, kind);
    let startup_file_path = shell_integration_startup_path(home, kind);
    let managed_file_installed = target_config_path.is_file();
    let mut status_warning = None;
    let source_block_installed = if let Some(path) = startup_file_path.as_deref() {
        match read_optional_utf8_file(path, "The shell startup file") {
            Ok(contents) => contents
                .as_deref()
                .is_some_and(contains_managed_source_block),
            Err(error) => {
                status_warning = Some(error);
                false
            }
        }
    } else {
        false
    };
    let installed =
        managed_file_installed && (kind == TerminalShellKind::Fish || source_block_installed);
    let message = if let Some(warning) = status_warning {
        warning
    } else if installed {
        format!(
            "Shift+Enter shell integration is installed for {}. Open a new terminal or source the startup file to use it.",
            kind.name()
        )
    } else {
        format!(
            "Shift+Enter shell integration is available for {} but not installed.",
            kind.name()
        )
    };

    Ok(TerminalShellIntegrationStatus {
        shell: Some(kind.name().to_string()),
        shell_path: detected.shell_path,
        supported: true,
        target_config_path: Some(target_config_path.to_string_lossy().into_owned()),
        startup_file_path: startup_file_path.map(|path| path.to_string_lossy().into_owned()),
        installed,
        managed_file_installed,
        source_block_installed,
        message,
    })
}

fn install_terminal_shell_integration_for_home(
    home: &Path,
    detected: DetectedTerminalShell,
) -> Result<TerminalShellIntegrationStatus, String> {
    let Some(kind) = detected.kind else {
        return Err(match detected.shell {
            Some(shell) => format!("Shift+Enter shell integration is not available for {shell}."),
            None => "Could not detect a supported login shell.".to_string(),
        });
    };

    let target_path = shell_integration_target_path(home, kind);
    let startup_update = if let (Some(startup_path), Some(block)) = (
        shell_integration_startup_path(home, kind),
        managed_source_block(kind),
    ) {
        let contents =
            read_optional_utf8_file(&startup_path, "The shell startup file")?.unwrap_or_default();
        Some((
            startup_path,
            install_managed_source_block(&contents, &block)?,
        ))
    } else {
        None
    };

    write_utf8_file(&target_path, shell_integration_snippet(kind))?;
    if let Some((startup_path, contents)) = startup_update {
        write_utf8_file(&startup_path, &contents)?;
    }

    terminal_shell_integration_status_for_home(home, detected)
}

fn uninstall_terminal_shell_integration_for_home(
    home: &Path,
    detected: DetectedTerminalShell,
) -> Result<TerminalShellIntegrationStatus, String> {
    let Some(kind) = detected.kind else {
        return Err(match detected.shell {
            Some(shell) => format!("Shift+Enter shell integration is not available for {shell}."),
            None => "Could not detect a supported login shell.".to_string(),
        });
    };

    remove_managed_file(&shell_integration_target_path(home, kind))?;
    if let Some(startup_path) = shell_integration_startup_path(home, kind) {
        if let Some(contents) = read_optional_utf8_file(&startup_path, "The shell startup file")? {
            let next = uninstall_managed_source_block(&contents)?;
            if next != contents {
                write_utf8_file(&startup_path, &next)?;
            }
        }
    }

    terminal_shell_integration_status_for_home(home, detected)
}

#[tauri::command]
pub fn list_terminal_settings(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<TerminalSettings, String> {
    let profile_directory = app.path().home_dir().map_err(db_error)?;
    let db = state.db.lock().map_err(db_error)?;
    let stored_font_family = get_app_setting(&db, FONT_FAMILY_SETTING_KEY).map_err(db_error)?;
    let stored_font_weight = get_app_setting(&db, FONT_WEIGHT_SETTING_KEY)
        .map_err(db_error)?
        .and_then(|value| value.parse::<u16>().ok());
    let stored_font_style = get_app_setting(&db, FONT_STYLE_SETTING_KEY).map_err(db_error)?;
    let (font_family, font_face, font_weight, font_style) = resolve_font_selection(
        terminal_font_catalog(),
        stored_font_family.as_deref(),
        stored_font_weight,
        stored_font_style.as_deref(),
    );
    Ok(TerminalSettings {
        enabled: terminal_enabled(&db),
        new_tab_directory: get_app_setting(&db, NEW_TAB_DIRECTORY_SETTING_KEY).map_err(db_error)?,
        new_pane_directory: get_app_setting(&db, NEW_PANE_DIRECTORY_SETTING_KEY)
            .map_err(db_error)?,
        inactive_pane_opacity: inactive_pane_opacity(&db),
        close_terminals_on_app_exit: close_terminals_on_app_exit(&db),
        copy_on_selection: copy_on_selection(&db),
        show_project_icons: show_project_icons(&db),
        font_family,
        font_face,
        font_weight,
        font_style,
        font_size: terminal_number_setting(
            &db,
            FONT_SIZE_SETTING_KEY,
            DEFAULT_FONT_SIZE,
            8.0,
            32.0,
        ),
        line_height: terminal_line_height(&db),
        horizontal_spacing: terminal_horizontal_spacing(&db),
        scrollback_lines: terminal_scrollback_lines(&db),
        shortcuts: terminal_shortcuts(&db),
        quickstart_rules: quickstart::load(&db)?,
        profile_directory: profile_directory.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub fn terminal_shell_integration_status(
    app: tauri::AppHandle,
) -> Result<TerminalShellIntegrationStatus, String> {
    let home = app.path().home_dir().map_err(db_error)?;
    terminal_shell_integration_status_for_home(&home, detected_login_shell())
}

#[tauri::command]
pub fn install_terminal_shell_integration(
    app: tauri::AppHandle,
) -> Result<TerminalShellIntegrationStatus, String> {
    let home = app.path().home_dir().map_err(db_error)?;
    install_terminal_shell_integration_for_home(&home, detected_login_shell())
}

#[tauri::command]
pub fn uninstall_terminal_shell_integration(
    app: tauri::AppHandle,
) -> Result<TerminalShellIntegrationStatus, String> {
    let home = app.path().home_dir().map_err(db_error)?;
    uninstall_terminal_shell_integration_for_home(&home, detected_login_shell())
}

#[tauri::command]
pub fn save_terminal_settings(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    terminal_state: tauri::State<'_, TerminalTabsState>,
    input: TerminalSettingsInput,
) -> Result<TerminalSettings, String> {
    let home = app.path().home_dir().map_err(db_error)?;
    let new_tab_directory = normalize_terminal_directory(&home, input.new_tab_directory)?;
    let new_pane_directory = normalize_terminal_directory(&home, input.new_pane_directory)?;
    let requested_opacity = input
        .inactive_pane_opacity
        .unwrap_or(DEFAULT_INACTIVE_PANE_OPACITY);
    if !requested_opacity.is_finite() {
        return Err("Inactive pane opacity must be a finite number.".to_string());
    }
    let inactive_pane_opacity = requested_opacity.clamp(0.2, 0.95);
    let requested_font_family = input
        .font_family
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_FONT_FAMILY.to_string());
    let requested_font_weight = input.font_weight.unwrap_or(DEFAULT_FONT_WEIGHT);
    let requested_font_style = input
        .font_style
        .unwrap_or_else(|| DEFAULT_FONT_STYLE.to_string());
    let (font_family, _font_face, font_weight, font_style) = validate_font_selection(
        terminal_font_catalog(),
        &requested_font_family,
        requested_font_weight,
        &requested_font_style,
    )?;
    let requested_font_size = input.font_size.unwrap_or(DEFAULT_FONT_SIZE);
    let requested_line_height = input.line_height.unwrap_or(DEFAULT_LINE_HEIGHT);
    let requested_horizontal_spacing = input
        .horizontal_spacing
        .unwrap_or(DEFAULT_HORIZONTAL_SPACING);
    let requested_scrollback_lines = input.scrollback_lines;
    let requested_shortcuts = input.shortcuts;
    if !requested_font_size.is_finite()
        || !requested_line_height.is_finite()
        || !requested_horizontal_spacing.is_finite()
    {
        return Err("Terminal font size and spacing must be finite numbers.".to_string());
    }
    let font_size = requested_font_size.clamp(8.0, 32.0);
    let line_height = if requested_line_height <= 2.0 {
        requested_line_height * 100.0
    } else {
        requested_line_height
    }
    .clamp(100.0, 200.0)
    .round();
    let horizontal_spacing = if requested_horizontal_spacing <= 2.0 {
        requested_horizontal_spacing * 100.0
    } else {
        requested_horizontal_spacing
    }
    .clamp(100.0, 200.0)
    .round();
    {
        let db = state.db.lock().map_err(db_error)?;
        let enabled = input.enabled.unwrap_or_else(|| terminal_enabled(&db));
        let scrollback_lines = requested_scrollback_lines
            .unwrap_or_else(|| terminal_scrollback_lines(&db) as i64)
            .clamp(0, MAX_SCROLLBACK_LINES as i64) as u32;
        let close_terminals_on_app_exit = input
            .close_terminals_on_app_exit
            .unwrap_or_else(|| close_terminals_on_app_exit(&db));
        let copy_on_selection = input
            .copy_on_selection
            .unwrap_or_else(|| copy_on_selection(&db));
        let show_project_icons = input
            .show_project_icons
            .unwrap_or_else(|| show_project_icons(&db));
        let shortcuts = requested_shortcuts.unwrap_or_else(|| terminal_shortcuts(&db));
        validate_terminal_shortcuts(&shortcuts)?;
        let quickstart_rules = match input.quickstart_rules {
            Some(rules) => rules,
            None => quickstart::load(&db)?,
        };
        quickstart::validate_for_save(&quickstart_rules)?;
        set_app_setting(
            &db,
            "terminal_enabled",
            Some(if enabled { "true" } else { "false" }),
        )
        .map_err(db_error)?;

        set_app_setting(
            &db,
            SHOW_PROJECT_ICONS_SETTING_KEY,
            Some(if show_project_icons { "true" } else { "false" }),
        )
        .map_err(db_error)?;

        set_app_setting(
            &db,
            NEW_TAB_DIRECTORY_SETTING_KEY,
            new_tab_directory.as_deref(),
        )
        .map_err(db_error)?;
        set_app_setting(
            &db,
            NEW_PANE_DIRECTORY_SETTING_KEY,
            new_pane_directory.as_deref(),
        )
        .map_err(db_error)?;
        let inactive_pane_opacity = inactive_pane_opacity.to_string();
        set_app_setting(
            &db,
            INACTIVE_PANE_OPACITY_SETTING_KEY,
            Some(&inactive_pane_opacity),
        )
        .map_err(db_error)?;
        set_app_setting(
            &db,
            CLOSE_TERMINALS_ON_APP_EXIT_SETTING_KEY,
            Some(if close_terminals_on_app_exit {
                "true"
            } else {
                "false"
            }),
        )
        .map_err(db_error)?;
        set_app_setting(
            &db,
            COPY_ON_SELECTION_SETTING_KEY,
            Some(if copy_on_selection { "true" } else { "false" }),
        )
        .map_err(db_error)?;
        set_app_setting(&db, FONT_FAMILY_SETTING_KEY, Some(&font_family)).map_err(db_error)?;
        set_app_setting(&db, FONT_WEIGHT_SETTING_KEY, Some(&font_weight.to_string()))
            .map_err(db_error)?;
        set_app_setting(&db, FONT_STYLE_SETTING_KEY, Some(&font_style)).map_err(db_error)?;
        set_app_setting(&db, FONT_SIZE_SETTING_KEY, Some(&font_size.to_string()))
            .map_err(db_error)?;
        set_app_setting(&db, LINE_HEIGHT_SETTING_KEY, Some(&line_height.to_string()))
            .map_err(db_error)?;
        set_app_setting(
            &db,
            HORIZONTAL_SPACING_SETTING_KEY,
            Some(&horizontal_spacing.to_string()),
        )
        .map_err(db_error)?;
        set_app_setting(
            &db,
            SCROLLBACK_LINES_SETTING_KEY,
            Some(&scrollback_lines.to_string()),
        )
        .map_err(db_error)?;
        quickstart::save(&db, &quickstart_rules)?;
        let shortcuts_json = serde_json::to_string(&shortcuts).map_err(db_error)?;
        set_app_setting(&db, SHORTCUTS_SETTING_KEY, Some(&shortcuts_json)).map_err(db_error)?;
    }
    let settings = list_terminal_settings(app.clone(), state)?;
    let snapshot = {
        let mut runtime = terminal_state.runtime.lock().map_err(db_error)?;
        runtime.new_tab_directory = new_tab_directory;
        runtime.new_pane_directory = new_pane_directory;
        runtime.enabled = settings.enabled;
        if !runtime.enabled {
            runtime.active_tab_id = MAIN_TAB_ID.to_string();
        }
        snapshot_from_runtime(&runtime)
    };
    apply_active_webview(&app, &snapshot.active_tab_id)?;
    if let Some(window) = app.get_window("main") {
        layout_webviews(&window)?;
    }
    emit_snapshot(&app, &snapshot);
    let _ = app.emit("terminal-settings-changed", &settings);
    Ok(settings)
}

fn pane_cwd(
    app: &tauri::AppHandle,
    runtime: &TerminalTabsRuntime,
    tab_id: &str,
    pane_id: &str,
) -> Result<PathBuf, String> {
    let home = app.path().home_dir().map_err(db_error)?;
    let tab = runtime
        .tabs
        .iter()
        .find(|tab| tab.id == tab_id)
        .ok_or_else(|| "Unknown terminal tab.".to_string())?;
    let pane = tab
        .root
        .find_pane(pane_id)
        .ok_or_else(|| "Unknown terminal pane.".to_string())?;
    let PaneNode::Pane { cwd, .. } = pane else {
        unreachable!()
    };
    Ok(cwd
        .as_ref()
        .map(PathBuf::from)
        .filter(|path| path.is_absolute() && path.is_dir())
        .unwrap_or(home))
}

fn resolve_terminal_path(cwd: &Path, home: &Path, candidate: &str) -> Option<PathBuf> {
    if candidate.is_empty()
        || candidate
            .chars()
            .any(|character| character == '\0' || character.is_control())
    {
        return None;
    }

    let expanded = if candidate == "~" {
        home.to_path_buf()
    } else if let Some(relative) = candidate
        .strip_prefix("~/")
        .or_else(|| candidate.strip_prefix("~\\"))
    {
        home.join(relative)
    } else {
        PathBuf::from(candidate)
    };
    let absolute = if expanded.is_absolute() {
        expanded
    } else {
        cwd.join(expanded)
    };
    canonical_terminal_entry(&absolute)
}

fn canonical_terminal_entry(path: &Path) -> Option<PathBuf> {
    let canonical = path.canonicalize().ok()?;
    let metadata = canonical.metadata().ok()?;
    (metadata.is_file() || metadata.is_dir()).then_some(canonical)
}

#[tauri::command]
pub fn resolve_terminal_paths(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
    pane_id: String,
    candidates: Vec<String>,
) -> Result<Vec<ResolvedTerminalPath>, String> {
    validate_terminal_caller(&webview, &tab_id)?;
    let home = app.path().home_dir().map_err(db_error)?;
    let cwd = {
        let runtime = state.runtime.lock().map_err(db_error)?;
        validate_pane(&runtime, &tab_id, &pane_id)?;
        let tracked_cwd = pane_cwd(&app, &runtime, &tab_id, &pane_id)?;
        runtime
            .sessions
            .get(&pane_id)
            .and_then(|session| session.process_id)
            .and_then(process_cwd)
            .unwrap_or(tracked_cwd)
    };

    Ok(candidates
        .iter()
        .enumerate()
        .filter_map(|(index, candidate)| {
            let path = resolve_terminal_path(&cwd, &home, candidate)?;
            Some(ResolvedTerminalPath {
                index,
                path: path.to_str()?.to_string(),
            })
        })
        .collect())
}

#[tauri::command]
pub fn open_terminal_path(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
    pane_id: String,
    path: String,
) -> Result<(), String> {
    validate_terminal_caller(&webview, &tab_id)?;
    {
        let runtime = state.runtime.lock().map_err(db_error)?;
        validate_pane(&runtime, &tab_id, &pane_id)?;
    }
    let candidate = Path::new(&path);
    if !candidate.is_absolute() {
        return Err("Terminal links must resolve to an absolute local path.".to_string());
    }
    let canonical = canonical_terminal_entry(candidate)
        .ok_or_else(|| "Terminal link must be an existing file or directory.".to_string())?;
    let canonical = canonical
        .to_str()
        .ok_or_else(|| "Terminal link is not valid UTF-8.".to_string())?;
    app.opener()
        .open_path(canonical, None::<&str>)
        .map_err(|error| format!("Could not open terminal link: {error}"))
}

fn next_attachment_id(runtime: &mut TerminalTabsRuntime) -> u64 {
    let id = runtime.next_attachment_id;
    runtime.next_attachment_id += 1;
    id
}

fn attach_to_running_session(
    state: &TerminalTabsState,
    tab_id: &str,
    pane_id: &str,
    cols: u16,
    rows: u16,
    on_output: Channel<InvokeResponseBody>,
    on_event: Channel<TerminalLifecycleEvent>,
) -> Result<TerminalAttachmentResult, String> {
    let mut runtime = state.runtime.lock().map_err(db_error)?;
    validate_pane(&runtime, tab_id, pane_id)?;
    let attachment_id = next_attachment_id(&mut runtime);
    let session = runtime
        .sessions
        .get_mut(pane_id)
        .ok_or_else(|| "The terminal process is not running.".to_string())?;
    session
        .master
        .resize(PtySize {
            rows: rows.max(1),
            cols: cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(db_error)?;
    let (truncated, chunks) = session.detached_output.take();
    if truncated {
        on_output
            .send(InvokeResponseBody::Raw(
                DETACHED_OUTPUT_TRUNCATED_NOTICE.to_vec(),
            ))
            .map_err(db_error)?;
    }
    for chunk in chunks {
        on_output
            .send(InvokeResponseBody::Raw(chunk))
            .map_err(db_error)?;
    }
    session.attachment = Some(TerminalAttachment {
        id: attachment_id,
        on_output,
        on_event,
    });
    Ok(TerminalAttachmentResult {
        attachment_id,
        shell: session.shell.clone(),
    })
}

fn route_terminal_output(
    app: &tauri::AppHandle,
    pane_id: &str,
    generation: u64,
    data: Vec<u8>,
) -> bool {
    let state = app.state::<TerminalTabsState>();
    let Ok(mut runtime) = state.runtime.lock() else {
        return false;
    };
    let Some(session) = runtime.sessions.get_mut(pane_id) else {
        return false;
    };
    if session.generation != generation {
        return false;
    }
    if let Some(attachment) = session.attachment.as_ref() {
        if attachment
            .on_output
            .send(InvokeResponseBody::Raw(data.clone()))
            .is_err()
        {
            session.attachment = None;
            session.detached_output.push(data);
        }
    } else {
        session.detached_output.push(data);
    }
    true
}

fn route_terminal_io_error(
    app: &tauri::AppHandle,
    pane_id: &str,
    generation: u64,
    message: String,
) {
    let state = app.state::<TerminalTabsState>();
    let channel = {
        let Ok(runtime) = state.runtime.lock() else {
            return;
        };
        runtime.sessions.get(pane_id).and_then(|session| {
            if session.generation == generation {
                session
                    .attachment
                    .as_ref()
                    .map(|attachment| attachment.on_event.clone())
            } else {
                None
            }
        })
    };
    if let Some(channel) = channel {
        let _ = channel.send(TerminalLifecycleEvent::Error { message });
    }
}

fn spawn_terminal_session(
    app: &tauri::AppHandle,
    state: &TerminalTabsState,
    tab_id: &str,
    pane_id: &str,
    cols: u16,
    rows: u16,
    on_output: Channel<InvokeResponseBody>,
    on_event: Channel<TerminalLifecycleEvent>,
) -> Result<TerminalAttachmentResult, String> {
    let cwd = {
        let runtime = state.runtime.lock().map_err(db_error)?;
        ensure_terminal_enabled(&runtime)?;
        validate_pane(&runtime, tab_id, pane_id)?;
        pane_cwd(app, &runtime, tab_id, pane_id)?
    };
    let pair = native_pty_system()
        .openpty(PtySize {
            rows: rows.max(1),
            cols: cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(db_error)?;
    let mut command = CommandBuilder::new_default_prog();
    configure_terminal_environment(&mut command);
    let shell = command.get_shell();
    command.cwd(cwd);
    let mut child = pair.slave.spawn_command(command).map_err(db_error)?;
    let process_id = child.process_id();
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(db_error)?;
    let writer = pair.master.take_writer().map_err(db_error)?;
    let mut killer = child.clone_killer();
    let (input, queued_input) = mpsc::channel::<Vec<u8>>();

    let (generation, attachment_id, flush_pending_input) = {
        let mut runtime = state.runtime.lock().map_err(db_error)?;
        if let Err(error) =
            ensure_terminal_enabled(&runtime).and_then(|_| validate_pane(&runtime, tab_id, pane_id))
        {
            let _ = killer.kill();
            return Err(error);
        }
        terminate_session(&mut runtime, pane_id);
        let generation = runtime.next_generation;
        runtime.next_generation += 1;
        let flush_pending_input = !runtime.startup_input_gates.contains(tab_id);
        if flush_pending_input {
            // Keep input queued until the reader is ready to drain echoed output.
            // Otherwise a large paste can fill both sides of the PTY and deadlock.
            runtime
                .pending_input
                .entry(pane_id.to_string())
                .or_default();
        }
        let attachment_id = next_attachment_id(&mut runtime);
        runtime.sessions.insert(
            pane_id.to_string(),
            TerminalSession {
                generation,
                shell: shell.clone(),
                process_id,
                master: pair.master,
                input,
                killer,
                attachment: Some(TerminalAttachment {
                    id: attachment_id,
                    on_output,
                    on_event,
                }),
                detached_output: DetachedOutputBuffer::default(),
            },
        );
        let tab = runtime
            .tabs
            .iter_mut()
            .find(|tab| tab.id == tab_id)
            .unwrap();
        if let Some(PaneNode::Pane {
            running, exit_code, ..
        }) = tab.root.find_pane_mut(pane_id)
        {
            *running = true;
            *exit_code = None;
        }
        (generation, attachment_id, flush_pending_input)
    };

    let writer_app = app.clone();
    let writer_pane_id = pane_id.to_string();
    let _writer_worker = start_terminal_writer(writer, queued_input, move |message| {
        route_terminal_io_error(&writer_app, &writer_pane_id, generation, message);
    });

    let reader_app = app.clone();
    let reader_pane_id = pane_id.to_string();
    let (reader_ready, wait_for_reader) = mpsc::sync_channel(0);
    thread::spawn(move || {
        let _ = reader_ready.send(());
        let mut buffer = vec![0_u8; 16 * 1024];
        loop {
            match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(count) => {
                    if !route_terminal_output(
                        &reader_app,
                        &reader_pane_id,
                        generation,
                        buffer[..count].to_vec(),
                    ) {
                        break;
                    }
                }
                Err(error) => {
                    route_terminal_io_error(
                        &reader_app,
                        &reader_pane_id,
                        generation,
                        error.to_string(),
                    );
                    break;
                }
            }
        }
    });
    wait_for_reader.recv().map_err(db_error)?;

    if flush_pending_input {
        let mut runtime = state.runtime.lock().map_err(db_error)?;
        let data = runtime.pending_input.remove(pane_id).unwrap_or_default();
        if !data.is_empty() {
            runtime
                .sessions
                .get(pane_id)
                .ok_or_else(|| "The terminal process is not running.".to_string())?
                .input
                .send(data)
                .map_err(db_error)?;
        }
    }

    let wait_app = app.clone();
    let wait_tab_id = tab_id.to_string();
    let wait_pane_id = pane_id.to_string();
    thread::spawn(move || {
        let result = child.wait();
        let state = wait_app.state::<TerminalTabsState>();
        let (update, event_channel, lifecycle_event) = {
            let Ok(mut runtime) = state.runtime.lock() else {
                return;
            };
            let is_current = runtime
                .sessions
                .get(&wait_pane_id)
                .is_some_and(|session| session.generation == generation);
            if !is_current {
                return;
            }
            let event_channel = runtime
                .sessions
                .get(&wait_pane_id)
                .and_then(|session| session.attachment.as_ref())
                .map(|attachment| attachment.on_event.clone());
            runtime.sessions.remove(&wait_pane_id);
            let Some(tab) = runtime.tabs.iter_mut().find(|tab| tab.id == wait_tab_id) else {
                return;
            };
            let Some(PaneNode::Pane {
                running, exit_code, ..
            }) = tab.root.find_pane_mut(&wait_pane_id)
            else {
                return;
            };
            *running = false;
            let lifecycle_event = match result {
                Ok(status) => {
                    *exit_code = Some(status.exit_code());
                    TerminalLifecycleEvent::Exited {
                        exit_code: status.exit_code(),
                        signal: status.signal().map(ToString::to_string),
                    }
                }
                Err(error) => {
                    *exit_code = Some(1);
                    TerminalLifecycleEvent::Error {
                        message: error.to_string(),
                    }
                }
            };
            (
                (tab.layout(), snapshot_from_runtime(&runtime)),
                event_channel,
                lifecycle_event,
            )
        };
        if let Some(channel) = event_channel {
            let _ = channel.send(lifecycle_event);
        }
        emit_layout(&wait_app, &update.0);
        emit_snapshot(&wait_app, &update.1);
    });
    let snapshot = state.snapshot()?;
    let layout = {
        let runtime = state.runtime.lock().map_err(db_error)?;
        runtime
            .tabs
            .iter()
            .find(|tab| tab.id == tab_id)
            .unwrap()
            .layout()
    };
    emit_layout(app, &layout);
    emit_snapshot(app, &snapshot);
    Ok(TerminalAttachmentResult {
        attachment_id,
        shell,
    })
}

#[tauri::command]
pub fn terminal_attach(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
    pane_id: String,
    cols: u16,
    rows: u16,
    on_output: Channel<InvokeResponseBody>,
    on_event: Channel<TerminalLifecycleEvent>,
) -> Result<TerminalAttachmentResult, String> {
    validate_terminal_caller(&webview, &tab_id)?;
    let (has_session, has_exited) = {
        let runtime = state.runtime.lock().map_err(db_error)?;
        validate_pane(&runtime, &tab_id, &pane_id)?;
        let has_exited = runtime
            .tabs
            .iter()
            .find(|tab| tab.id == tab_id)
            .and_then(|tab| tab.root.find_pane(&pane_id))
            .is_some_and(|pane| {
                matches!(
                    pane,
                    PaneNode::Pane {
                        exit_code: Some(_),
                        ..
                    }
                )
            });
        (runtime.sessions.contains_key(&pane_id), has_exited)
    };
    if has_session {
        attach_to_running_session(&state, &tab_id, &pane_id, cols, rows, on_output, on_event)
    } else if has_exited {
        Err("The terminal process has exited. Restart it explicitly to continue.".to_string())
    } else {
        spawn_terminal_session(
            &app, &state, &tab_id, &pane_id, cols, rows, on_output, on_event,
        )
    }
}

#[tauri::command]
pub fn restart_terminal(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
    pane_id: String,
    cols: u16,
    rows: u16,
    on_output: Channel<InvokeResponseBody>,
    on_event: Channel<TerminalLifecycleEvent>,
) -> Result<TerminalAttachmentResult, String> {
    validate_terminal_caller(&webview, &tab_id)?;
    spawn_terminal_session(
        &app, &state, &tab_id, &pane_id, cols, rows, on_output, on_event,
    )
}

#[tauri::command]
pub fn terminal_detach(
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
    pane_id: String,
    attachment_id: u64,
) -> Result<(), String> {
    validate_terminal_caller(&webview, &tab_id)?;
    let mut runtime = state.runtime.lock().map_err(db_error)?;
    validate_pane(&runtime, &tab_id, &pane_id)?;
    if let Some(session) = runtime.sessions.get_mut(&pane_id) {
        if session
            .attachment
            .as_ref()
            .is_some_and(|attachment| attachment.id == attachment_id)
        {
            session.attachment = None;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn terminal_write(
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
    pane_id: String,
    data: String,
) -> Result<(), String> {
    validate_terminal_caller(&webview, &tab_id)?;
    let mut runtime = state.runtime.lock().map_err(db_error)?;
    validate_pane(&runtime, &tab_id, &pane_id)?;
    if runtime.startup_input_gates.contains(&tab_id) || runtime.pending_input.contains_key(&pane_id)
    {
        runtime
            .pending_input
            .entry(pane_id)
            .or_default()
            .extend_from_slice(data.as_bytes());
        return Ok(());
    }
    let session = runtime
        .sessions
        .get(&pane_id)
        .ok_or_else(|| "The terminal process is not running.".to_string())?;
    session.input.send(data.into_bytes()).map_err(db_error)
}

#[tauri::command]
pub fn complete_terminal_startup_input(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
    data: String,
) -> Result<(), String> {
    validate_management_caller(&webview)?;
    complete_terminal_startup_input_inner(&app, &state, &tab_id, data)
}

fn complete_terminal_startup_input_inner(
    app: &tauri::AppHandle,
    state: &TerminalTabsState,
    tab_id: &str,
    data: String,
) -> Result<(), String> {
    {
        let mut runtime = state.runtime.lock().map_err(db_error)?;
        let pane_id = runtime
            .tabs
            .iter()
            .find(|tab| tab.id == tab_id)
            .map(|tab| tab.focused_pane_id.clone())
            .ok_or_else(|| "Unknown terminal tab.".to_string())?;
        if !runtime.startup_input_gates.remove(tab_id) {
            return Err("The terminal tab is not waiting for startup input.".to_string());
        }

        let mut ordered_input = data.into_bytes();
        if let Some(suffix) = runtime.pending_input.remove(&pane_id) {
            ordered_input.extend_from_slice(&suffix);
        }
        if let Some(session) = runtime.sessions.get(&pane_id) {
            if !ordered_input.is_empty() {
                session.input.send(ordered_input).map_err(db_error)?;
            }
        } else {
            // Keep an empty entry as a startup marker so input arriving between
            // this handoff and terminal_attach is still queued instead of lost.
            runtime.pending_input.insert(pane_id, ordered_input);
        }
    }
    apply_active_webview(app, tab_id)
}

#[tauri::command]
pub fn terminal_surface_ready(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
    pane_id: String,
) -> Result<(), String> {
    validate_terminal_caller(&webview, &tab_id)?;
    let ready = {
        let runtime = state.runtime.lock().map_err(db_error)?;
        validate_pane(&runtime, &tab_id, &pane_id)?;
        runtime.startup_input_gates.contains(&tab_id)
            && runtime.sessions.contains_key(&pane_id)
            && runtime
                .tabs
                .iter()
                .any(|tab| tab.id == tab_id && tab.focused_pane_id == pane_id)
    };
    if ready {
        app.emit(
            "terminal-startup-ready",
            serde_json::json!({ "tabId": tab_id }),
        )
        .map_err(db_error)?;
    }
    Ok(())
}

#[tauri::command]
pub fn terminal_resize(
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
    pane_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    validate_terminal_caller(&webview, &tab_id)?;
    let runtime = state.runtime.lock().map_err(db_error)?;
    validate_pane(&runtime, &tab_id, &pane_id)?;
    let Some(session) = runtime.sessions.get(&pane_id) else {
        return Ok(());
    };
    session
        .master
        .resize(PtySize {
            rows: rows.max(1),
            cols: cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(db_error)
}

#[tauri::command]
pub fn terminal_set_title(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
    pane_id: String,
    title: String,
) -> Result<WorkspaceTabsSnapshot, String> {
    validate_terminal_caller(&webview, &tab_id)?;
    let normalized = title.trim().chars().take(120).collect::<String>();
    if normalized.is_empty() {
        return state.snapshot();
    }
    let (layout, snapshot) = {
        let mut runtime = state.runtime.lock().map_err(db_error)?;
        validate_pane(&runtime, &tab_id, &pane_id)?;
        let tab = runtime
            .tabs
            .iter_mut()
            .find(|tab| tab.id == tab_id)
            .unwrap();
        let PaneNode::Pane { title, .. } = tab.root.find_pane_mut(&pane_id).unwrap() else {
            unreachable!()
        };
        *title = normalized;
        let layout = tab.layout();
        mark_terminal_tabs_dirty(&mut runtime);
        (layout, snapshot_from_runtime(&runtime))
    };
    emit_layout(&app, &layout);
    emit_snapshot(&app, &snapshot);
    persist_terminal_tabs_in_background(&app);
    Ok(snapshot)
}

fn local_osc_host(host: &str) -> bool {
    if host.is_empty() || host.eq_ignore_ascii_case("localhost") {
        return true;
    }
    ["HOST", "HOSTNAME", "COMPUTERNAME"]
        .into_iter()
        .filter_map(|name| std::env::var(name).ok())
        .any(|local| local.eq_ignore_ascii_case(host))
}

#[tauri::command]
pub fn terminal_set_cwd(
    app: tauri::AppHandle,
    webview: Webview,
    state: tauri::State<'_, TerminalTabsState>,
    tab_id: String,
    pane_id: String,
    host: String,
    path: String,
) -> Result<TerminalLayout, String> {
    validate_terminal_caller(&webview, &tab_id)?;
    let candidate = Path::new(&path);
    if !local_osc_host(&host) || !candidate.is_absolute() || !candidate.is_dir() {
        return Err("Terminal cwd must be an existing local absolute directory.".to_string());
    }
    let layout = {
        let mut runtime = state.runtime.lock().map_err(db_error)?;
        validate_pane(&runtime, &tab_id, &pane_id)?;
        let tab = runtime
            .tabs
            .iter_mut()
            .find(|tab| tab.id == tab_id)
            .unwrap();
        let PaneNode::Pane { cwd, .. } = tab.root.find_pane_mut(&pane_id).unwrap() else {
            unreachable!()
        };
        *cwd = Some(path);
        let layout = tab.layout();
        mark_terminal_tabs_dirty(&mut runtime);
        layout
    };
    emit_layout(&app, &layout);
    emit_snapshot(&app, &state.snapshot()?);
    persist_terminal_tabs_in_background(&app);
    Ok(layout)
}

fn update_terminal_cwd(
    runtime: &mut TerminalTabsRuntime,
    tab_id: &str,
    pane_id: &str,
    path: String,
) -> Option<(TerminalLayout, WorkspaceTabsSnapshot)> {
    let tab = runtime.tabs.iter_mut().find(|tab| tab.id == tab_id)?;
    let PaneNode::Pane { cwd, .. } = tab.root.find_pane_mut(pane_id)? else {
        return None;
    };
    if cwd.as_deref() == Some(path.as_str()) {
        return None;
    }
    *cwd = Some(path);
    let layout = tab.layout();
    mark_terminal_tabs_dirty(runtime);
    Some((layout, snapshot_from_runtime(runtime)))
}

#[tauri::command]
pub async fn refresh_terminal_cwd(
    app: tauri::AppHandle,
    webview: Webview,
    tab_id: String,
    pane_id: String,
) -> Result<(), String> {
    validate_terminal_caller(&webview, &tab_id)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<TerminalTabsState>();
        let process_id = {
            let runtime = state.runtime.lock().map_err(db_error)?;
            validate_pane(&runtime, &tab_id, &pane_id)?;
            runtime
                .sessions
                .get(&pane_id)
                .and_then(|session| session.process_id)
        };
        // Process lookup can spawn lsof on macOS; keep it off the UI thread and outside locks.
        let Some(path) = process_id.and_then(process_cwd) else {
            return Ok(());
        };
        let Some(path) = path.to_str().filter(|_| path.is_dir()) else {
            return Ok(());
        };
        let changed = {
            let mut runtime = state.runtime.lock().map_err(db_error)?;
            if runtime
                .sessions
                .get(&pane_id)
                .and_then(|session| session.process_id)
                != process_id
            {
                return Ok(());
            }
            update_terminal_cwd(&mut runtime, &tab_id, &pane_id, path.to_string())
        };
        if let Some((layout, snapshot)) = changed {
            emit_layout(&app, &layout);
            emit_snapshot(&app, &snapshot);
            persist_terminal_tabs_in_background(&app);
        }
        Ok(())
    })
    .await
    .map_err(db_error)?
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminalTabIcon {
    id: String,
    name: String,
    project_name: Option<String>,
    color: Option<String>,
    favicon: Option<String>,
}

struct TerminalProjectDirectory {
    id: String,
    name: String,
    color: String,
    path: PathBuf,
}

fn terminal_favicon(
    directory: &Path,
    project_directory: Option<&Path>,
) -> Option<(String, String)> {
    let mut directories = vec![directory];
    if let Some(project_directory) = project_directory.filter(|path| *path != directory) {
        directories.push(project_directory);
    }
    for directory in directories {
        for relative in [
            "favicon.ico",
            "public/favicon.ico",
            "public/app-icon.png",
            "assets/icon-prod-ios.png",
            "assets/icon.png",
        ] {
            let path = directory.join(relative);
            // Read only these common filenames, bounded to 1 MiB.
            if let Ok(file) = fs::File::open(&path) {
                let mut bytes = Vec::new();
                if file.take(1024 * 1024 + 1).read_to_end(&mut bytes).is_ok()
                    && bytes.len() <= 1024 * 1024
                {
                    let mime = if bytes.starts_with(&[0, 0, 1, 0]) {
                        "image/x-icon"
                    } else if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
                        "image/png"
                    } else {
                        continue;
                    };
                    return Some((
                        path.to_string_lossy().into_owned(),
                        format!("data:{mime};base64,{}", BASE64_STANDARD.encode(bytes)),
                    ));
                }
            }
        }
    }
    None
}

fn terminal_tab_icons(
    root: &PaneNode,
    projects: &[TerminalProjectDirectory],
) -> Vec<TerminalTabIcon> {
    let mut pane_ids = Vec::new();
    root.pane_ids(&mut pane_ids);
    let mut icons: Vec<TerminalTabIcon> = Vec::new();
    for pane_id in pane_ids {
        let Some(PaneNode::Pane { cwd: Some(cwd), .. }) = root.find_pane(&pane_id) else {
            continue;
        };
        let Ok(directory) = fs::canonicalize(cwd) else {
            continue;
        };
        let matching: Vec<_> = projects
            .iter()
            .filter(|project| directory.starts_with(&project.path))
            .collect();
        if matching.is_empty() {
            if let Some((path, favicon)) = terminal_favicon(&directory, None) {
                if !icons.iter().any(|icon| icon.id == path) {
                    icons.push(TerminalTabIcon {
                        id: path,
                        name: directory
                            .file_name()
                            .unwrap_or_default()
                            .to_string_lossy()
                            .into_owned(),
                        project_name: None,
                        color: None,
                        favicon: Some(favicon),
                    });
                }
            }
        } else {
            for project in matching {
                let favicon =
                    terminal_favicon(&directory, Some(&project.path)).map(|(_, data)| data);
                if let Some(icon) = icons.iter_mut().find(|icon| icon.id == project.id) {
                    if icon.favicon.is_none() {
                        icon.favicon = favicon;
                    }
                } else {
                    icons.push(TerminalTabIcon {
                        id: project.id.clone(),
                        name: project.name.clone(),
                        project_name: Some(project.name.clone()),
                        color: Some(project.color.clone()),
                        favicon,
                    });
                }
            }
        }
    }
    // Project order is stable regardless of which split pane currently has focus.
    icons.sort_by_key(|icon| {
        projects
            .iter()
            .position(|project| project.id == icon.id)
            .unwrap_or(usize::MAX)
    });
    icons
}

#[tauri::command]
pub fn list_terminal_tab_projects(
    state: tauri::State<'_, AppState>,
    terminal_state: tauri::State<'_, TerminalTabsState>,
) -> Result<HashMap<String, Vec<TerminalTabIcon>>, String> {
    // Never hold the database and terminal runtime locks together.
    let projects = {
        let db = state.db.lock().map_err(db_error)?;
        let mut statement = db
            .prepare(
                "SELECT p.id, p.name, p.color, l.path FROM projects p
             JOIN local_resources l ON l.project_id = p.id
             ORDER BY p.created_at ASC, p.id ASC, length(l.path) DESC",
            )
            .map_err(db_error)?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                ))
            })
            .map_err(db_error)?;
        let mut projects = Vec::new();
        for row in rows {
            let (id, name, color, path) = row.map_err(db_error)?;
            if let Ok(path) = fs::canonicalize(path) {
                projects.push(TerminalProjectDirectory {
                    id,
                    name,
                    color,
                    path,
                });
            }
        }
        projects
    };
    let tabs: Vec<_> = {
        let runtime = terminal_state.runtime.lock().map_err(db_error)?;
        runtime
            .tabs
            .iter()
            .map(|tab| (tab.id.clone(), tab.root.clone()))
            .collect()
    };
    Ok(tabs
        .into_iter()
        .map(|(id, root)| (id, terminal_tab_icons(&root, &projects)))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        io,
        sync::{Arc, Barrier},
        time::{Duration, SystemTime, UNIX_EPOCH},
    };

    struct BlockingWriter {
        entered: Arc<Barrier>,
        release: Arc<Barrier>,
        output: Arc<Mutex<Vec<u8>>>,
        block_first_write: bool,
    }

    impl Write for BlockingWriter {
        fn write(&mut self, data: &[u8]) -> io::Result<usize> {
            if self.block_first_write {
                self.block_first_write = false;
                self.entered.wait();
                self.release.wait();
            }
            self.output.lock().unwrap().extend_from_slice(data);
            Ok(data.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    struct FailingWriter;

    impl Write for FailingWriter {
        fn write(&mut self, _data: &[u8]) -> io::Result<usize> {
            Err(io::Error::new(io::ErrorKind::BrokenPipe, "writer failed"))
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn disabled_terminal_hides_tabs_and_prevents_activation_without_deleting_layouts() {
        let mut runtime = runtime(&["tab"], MAIN_TAB_ID);
        runtime.enabled = false;
        let snapshot = snapshot_from_runtime(&runtime);
        assert!(!snapshot.terminal_enabled);
        assert_eq!(snapshot.tabs.len(), 1);
        assert!(activate_runtime_tab(&mut runtime, "tab").is_err());
        assert!(activate_runtime_tab(&mut runtime, MAIN_TAB_ID).is_ok());
        assert_eq!(runtime.tabs.len(), 1);
        runtime.enabled = true;
        assert_eq!(snapshot_from_runtime(&runtime).tabs.len(), 2);
        assert!(activate_runtime_tab(&mut runtime, "tab").is_ok());
    }

    #[test]
    fn terminal_enabled_defaults_on_and_reads_disabled_setting() {
        let db = SqliteConnection::open_in_memory().unwrap();
        crate::init_database(&db).unwrap();
        assert!(terminal_enabled(&db));
        set_app_setting(&db, "terminal_enabled", Some("false")).unwrap();
        assert!(!terminal_enabled(&db));
        set_app_setting(&db, "terminal_enabled", Some("true")).unwrap();
        assert!(terminal_enabled(&db));
    }

    fn runtime(ids: &[&str], active: &str) -> TerminalTabsRuntime {
        TerminalTabsRuntime {
            enabled: true,
            tabs: ids
                .iter()
                .map(|id| TerminalTab::new((*id).to_string(), (*id).to_string()))
                .collect(),
            active_tab_id: active.to_string(),
            new_tab_directory: None,
            new_pane_directory: None,
            sessions: HashMap::new(),
            pending_input: HashMap::new(),
            startup_input_gates: HashSet::new(),
            next_generation: 1,
            next_attachment_id: 1,
            persistence_revision: 0,
            persisted_revision: 0,
            persistence_degraded: false,
            persistence_worker_running: false,
        }
    }

    fn temp_shell_home(name: &str) -> PathBuf {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("devcrashflash-{name}-{suffix}"));
        std::fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn live_directory_updates_refresh_icon_paths_only_when_the_directory_changes() {
        let mut runtime = runtime(&["one"], "one");
        let revision = runtime.persistence_revision;
        let (layout, snapshot) =
            update_terminal_cwd(&mut runtime, "one", "one", "/tmp/project".into()).unwrap();
        assert!(
            matches!(layout.root, PaneNode::Pane { cwd: Some(ref cwd), .. } if cwd == "/tmp/project")
        );
        assert_eq!(snapshot.tabs[1].icon_directories, vec!["/tmp/project"]);
        assert_eq!(runtime.persistence_revision, revision + 1);
        assert!(update_terminal_cwd(&mut runtime, "one", "one", "/tmp/project".into()).is_none());
        assert_eq!(runtime.persistence_revision, revision + 1);
        assert!(update_terminal_cwd(&mut runtime, "closed", "one", "/tmp".into()).is_none());
    }

    #[test]
    fn favicon_lookup_is_bounded_to_common_files_and_prefers_current_directory() {
        let root = temp_shell_home("tab-favicon");
        let nested = root.join("src/components");
        fs::create_dir_all(&nested).unwrap();
        fs::create_dir_all(root.join("public")).unwrap();
        let ico = [0, 0, 1, 0, 1, 0];
        fs::write(root.join("public/favicon.ico"), ico).unwrap();
        // Unconnected directories do not walk arbitrary ancestors.
        assert!(terminal_favicon(&nested, None).is_none());
        let (path, _) = terminal_favicon(&nested, Some(&root)).unwrap();
        assert_eq!(Path::new(&path), root.join("public/favicon.ico"));
        fs::write(root.join("favicon.ico"), ico).unwrap();
        let (path, _) = terminal_favicon(&nested, Some(&root)).unwrap();
        assert_eq!(Path::new(&path), root.join("favicon.ico"));
        fs::create_dir_all(nested.join("public")).unwrap();
        fs::write(nested.join("public/favicon.ico"), ico).unwrap();
        let (path, _) = terminal_favicon(&nested, Some(&root)).unwrap();
        assert_eq!(Path::new(&path), nested.join("public/favicon.ico"));
        fs::write(nested.join("favicon.ico"), b"invalid").unwrap();
        assert!(terminal_favicon(&nested, None).is_some());
        fs::write(nested.join("favicon.ico"), ico).unwrap();
        let (path, data) = terminal_favicon(&nested, None).unwrap();
        assert_eq!(Path::new(&path), nested.join("favicon.ico"));
        assert!(data.starts_with("data:image/x-icon;base64,"));
        fs::write(nested.join("favicon.ico"), vec![0; 1024 * 1024 + 1]).unwrap();
        fs::remove_file(nested.join("public/favicon.ico")).unwrap();
        assert!(terminal_favicon(&nested, None).is_none());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn app_icon_lookup_supports_png_assets_after_favicons() {
        let root = temp_shell_home("tab-png-icon");
        let png = b"\x89PNG\r\n\x1a\n";
        fs::create_dir_all(root.join("assets")).unwrap();
        fs::write(root.join("assets/icon.png"), png).unwrap();
        let (path, data) = terminal_favicon(&root, None).unwrap();
        assert_eq!(Path::new(&path), root.join("assets/icon.png"));
        assert!(data.starts_with("data:image/png;base64,"));
        fs::write(root.join("assets/icon-prod-ios.png"), png).unwrap();
        assert_eq!(
            Path::new(&terminal_favicon(&root, None).unwrap().0),
            root.join("assets/icon-prod-ios.png")
        );
        fs::write(root.join("favicon.ico"), [0, 0, 1, 0, 1, 0]).unwrap();
        assert_eq!(
            Path::new(&terminal_favicon(&root, None).unwrap().0),
            root.join("favicon.ico")
        );
        fs::remove_file(root.join("favicon.ico")).unwrap();
        fs::write(root.join("assets/icon-prod-ios.png"), b"invalid png").unwrap();
        assert_eq!(
            Path::new(&terminal_favicon(&root, None).unwrap().0),
            root.join("assets/icon.png")
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn terminal_icons_match_projects_deduplicate_panes_and_fall_back() {
        let root = temp_shell_home("tab-projects");
        let app = root.join("app");
        let nested = app.join("src");
        let sibling = root.join("app-other");
        fs::create_dir_all(&nested).unwrap();
        fs::create_dir_all(&sibling).unwrap();
        let projects = vec![
            TerminalProjectDirectory {
                id: "a".into(),
                name: "App".into(),
                color: "#2563eb".into(),
                path: fs::canonicalize(&app).unwrap(),
            },
            TerminalProjectDirectory {
                id: "b".into(),
                name: "Other".into(),
                color: "#16a34a".into(),
                path: fs::canonicalize(&sibling).unwrap(),
            },
        ];
        let mut pane = PaneNode::pane("one", "~", Some(nested.to_string_lossy().into_owned()));
        let icons = terminal_tab_icons(&pane, &projects);
        assert_eq!(icons.len(), 1);
        assert_eq!(icons[0].project_name.as_deref(), Some("App"));
        assert!(icons[0].favicon.is_none());
        pane.replace_pane_with_split(
            "one",
            "split".into(),
            SplitAxis::Columns,
            PaneNode::pane("two", "~", Some(app.to_string_lossy().into_owned())),
        );
        assert_eq!(terminal_tab_icons(&pane, &projects).len(), 1);
        pane.replace_pane_with_split(
            "two",
            "split-two".into(),
            SplitAxis::Rows,
            PaneNode::pane("three", "~", Some(sibling.to_string_lossy().into_owned())),
        );
        assert_eq!(
            terminal_tab_icons(&pane, &projects)
                .iter()
                .map(|icon| icon.id.as_str())
                .collect::<Vec<_>>(),
            vec!["a", "b"]
        );
        fs::create_dir_all(app.join("public")).unwrap();
        fs::write(app.join("public/favicon.ico"), [0, 0, 1, 0, 1, 0]).unwrap();
        assert!(terminal_tab_icons(&pane, &projects)[0].favicon.is_some());
        let unconnected = PaneNode::pane("free", "~", Some(app.to_string_lossy().into_owned()));
        let icons = terminal_tab_icons(&unconnected, &[]);
        assert_eq!(icons.len(), 1);
        assert!(icons[0].project_name.is_none());
        assert!(icons[0].favicon.is_some());
        assert!(terminal_tab_icons(&PaneNode::pane("missing", "~", None), &projects).is_empty());
        #[cfg(unix)]
        {
            let alias = root.join("alias");
            std::os::unix::fs::symlink(&nested, &alias).unwrap();
            let linked = PaneNode::pane("linked", "~", Some(alias.to_string_lossy().into_owned()));
            assert_eq!(terminal_tab_icons(&linked, &projects)[0].id, "a");
        }
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn project_icons_setting_defaults_to_enabled_and_respects_disabled() {
        let db = SqliteConnection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);")
            .unwrap();
        assert!(show_project_icons(&db));
        set_app_setting(&db, SHOW_PROJECT_ICONS_SETTING_KEY, Some("false")).unwrap();
        assert!(!show_project_icons(&db));
        set_app_setting(&db, SHOW_PROJECT_ICONS_SETTING_KEY, Some("true")).unwrap();
        assert!(show_project_icons(&db));
    }

    #[test]
    fn detects_supported_terminal_shells_from_shell_paths() {
        assert_eq!(
            detect_terminal_shell_from_path(Some("/opt/homebrew/bin/fish")).kind,
            Some(TerminalShellKind::Fish)
        );
        assert_eq!(
            detect_terminal_shell_from_path(Some("/bin/-zsh")).kind,
            Some(TerminalShellKind::Zsh)
        );
        assert_eq!(
            detect_terminal_shell_from_path(Some("/usr/local/bin/bash")).kind,
            Some(TerminalShellKind::Bash)
        );
        assert_eq!(
            detect_terminal_shell_from_path(Some("/bin/tcsh")).kind,
            None
        );
        assert_eq!(detect_terminal_shell_from_path(None).kind, None);
    }

    #[test]
    fn generates_exact_shift_enter_shell_snippets() {
        assert_eq!(
            managed_source_block(TerminalShellKind::Zsh).unwrap(),
            "# >>> Station Shift+Enter integration >>>\n[ -r \"$HOME/.config/station/shell-integration.zsh\" ] && . \"$HOME/.config/station/shell-integration.zsh\"\n# <<< Station Shift+Enter integration <<<\n"
        );
        assert!(shell_integration_snippet(TerminalShellKind::Zsh)
            .contains("bindkey $'\\e[13;2u' station_shift_enter_newline"));
        assert!(shell_integration_snippet(TerminalShellKind::Bash)
            .contains("bind -x '\"\\e[13;2u\": __station_shift_enter_newline'"));
        assert!(shell_integration_snippet(TerminalShellKind::Fish)
            .contains("bind \\e\\[13\\;2u insert-line-under"));
    }

    #[test]
    fn installs_zsh_integration_idempotently_without_duplicate_source_blocks() {
        let home = temp_shell_home("zsh-shift-enter-install");
        std::fs::write(home.join(".zshrc"), "export PATH=/example/bin:$PATH\n").unwrap();
        let shell = detect_terminal_shell_from_path(Some("/bin/zsh"));

        let first = install_terminal_shell_integration_for_home(&home, shell.clone()).unwrap();
        let second = install_terminal_shell_integration_for_home(&home, shell).unwrap();
        let zshrc = std::fs::read_to_string(home.join(".zshrc")).unwrap();

        assert!(first.installed);
        assert!(second.installed);
        assert_eq!(zshrc.matches(STATION_SHIFT_ENTER_BEGIN).count(), 1);
        assert_eq!(zshrc.matches(STATION_SHIFT_ENTER_END).count(), 1);
        assert!(
            std::fs::read_to_string(home.join(".config/station/shell-integration.zsh"))
                .unwrap()
                .contains("LBUFFER+=$'\\n'")
        );

        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn installs_fish_integration_as_a_managed_conf_file_only() {
        let home = temp_shell_home("fish-shift-enter-install");
        let status = install_terminal_shell_integration_for_home(
            &home,
            detect_terminal_shell_from_path(Some("/usr/local/bin/fish")),
        )
        .unwrap();

        assert!(status.installed);
        assert!(status.managed_file_installed);
        assert!(!status.source_block_installed);
        assert!(
            std::fs::read_to_string(home.join(".config/fish/conf.d/station-shift-enter.fish"))
                .unwrap()
                .contains("insert-line-under")
        );

        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn uninstalls_only_station_managed_shell_integration() {
        let home = temp_shell_home("bash-shift-enter-uninstall");
        std::fs::write(home.join(".bashrc"), "alias ll='ls -la'\n").unwrap();
        let shell = detect_terminal_shell_from_path(Some("/bin/bash"));
        install_terminal_shell_integration_for_home(&home, shell.clone()).unwrap();

        let status = uninstall_terminal_shell_integration_for_home(&home, shell).unwrap();
        let bashrc = std::fs::read_to_string(home.join(".bashrc")).unwrap();

        assert!(!status.installed);
        assert!(!home.join(".config/station/shell-integration.bash").exists());
        assert!(bashrc.contains("alias ll='ls -la'"));
        assert!(!bashrc.contains(STATION_SHIFT_ENTER_BEGIN));

        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn rejects_unsupported_shells_and_non_utf8_startup_files_safely() {
        let home = temp_shell_home("unsupported-shift-enter");
        let unsupported = install_terminal_shell_integration_for_home(
            &home,
            detect_terminal_shell_from_path(Some("/bin/tcsh")),
        );
        assert!(unsupported.unwrap_err().contains("not available"));

        std::fs::write(home.join(".zshrc"), [0xff, 0xfe, 0xfd]).unwrap();
        let invalid_utf8 = install_terminal_shell_integration_for_home(
            &home,
            detect_terminal_shell_from_path(Some("/bin/zsh")),
        );
        assert!(invalid_utf8.unwrap_err().contains("not valid UTF-8"));
        assert_eq!(
            std::fs::read(home.join(".zshrc")).unwrap(),
            [0xff, 0xfe, 0xfd]
        );
        assert!(!home.join(".config/station/shell-integration.zsh").exists());

        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn status_reports_non_utf8_startup_files_without_failing_app_startup() {
        let home = temp_shell_home("non-utf8-shift-enter-status");
        std::fs::write(home.join(".bashrc"), [0xff, 0xfe, 0xfd]).unwrap();

        let status = terminal_shell_integration_status_for_home(
            &home,
            detect_terminal_shell_from_path(Some("/bin/bash")),
        )
        .unwrap();

        assert!(status.supported);
        assert!(!status.installed);
        assert!(status.message.contains("not valid UTF-8"));

        std::fs::remove_dir_all(home).unwrap();
    }

    #[test]
    fn activating_tabs_is_runtime_only_and_never_marks_persistence_dirty() {
        let mut runtime = runtime(&["one"], MAIN_TAB_ID);

        activate_runtime_tab(&mut runtime, "one").unwrap();

        assert_eq!(runtime.active_tab_id, "one");
        assert_eq!(runtime.persistence_revision, 0);
        assert!(!runtime.persistence_worker_running);
        assert!(activate_runtime_tab(&mut runtime, "missing").is_err());
    }

    #[test]
    fn persistence_failure_degrades_without_discarding_runtime_changes() {
        let mut runtime = runtime(&["one"], "one");
        runtime
            .tabs
            .push(TerminalTab::new("two".into(), "two".into()));
        mark_terminal_tabs_dirty(&mut runtime);
        assert!(begin_terminal_persistence(&mut runtime));
        let revision = runtime.persistence_revision;

        let (status_changed, retry) = finish_terminal_persistence(&mut runtime, revision, false);

        assert!(status_changed);
        assert!(!retry);
        assert!(runtime.persistence_degraded);
        assert!(!runtime.persistence_worker_running);
        assert_eq!(runtime.tabs.len(), 2);
        assert_eq!(snapshot_from_runtime(&runtime).tabs.len(), 3);
    }

    #[test]
    fn persistence_coalesces_newer_revisions_and_clears_warning_after_retry() {
        let mut runtime = runtime(&["one"], "one");
        mark_terminal_tabs_dirty(&mut runtime);
        assert!(begin_terminal_persistence(&mut runtime));
        let first_revision = runtime.persistence_revision;
        mark_terminal_tabs_dirty(&mut runtime);

        let (status_changed, retry) =
            finish_terminal_persistence(&mut runtime, first_revision, true);
        assert!(!status_changed);
        assert!(retry);
        assert!(runtime.persistence_worker_running);
        assert_eq!(runtime.persisted_revision, first_revision);

        let latest_revision = runtime.persistence_revision;
        let (status_changed, retry) =
            finish_terminal_persistence(&mut runtime, latest_revision, false);
        assert!(status_changed);
        assert!(!retry);
        assert!(runtime.persistence_degraded);

        mark_terminal_tabs_dirty(&mut runtime);
        assert!(begin_terminal_persistence(&mut runtime));
        let retry_revision = runtime.persistence_revision;
        let (status_changed, retry) =
            finish_terminal_persistence(&mut runtime, retry_revision, true);
        assert!(status_changed);
        assert!(!retry);
        assert!(!runtime.persistence_degraded);
        assert_eq!(runtime.persisted_revision, retry_revision);
    }

    #[test]
    fn persistence_payload_releases_runtime_before_blocking_io() {
        let state = Arc::new(TerminalTabsState {
            runtime: Mutex::new(runtime(&["one"], "one")),
        });
        let payload_ready = Arc::new(Barrier::new(2));
        let release_io = Arc::new(Barrier::new(2));
        let worker_state = Arc::clone(&state);
        let worker_ready = Arc::clone(&payload_ready);
        let worker_release = Arc::clone(&release_io);
        let worker = thread::spawn(move || {
            let payload = terminal_persistence_payload(&worker_state).unwrap();
            worker_ready.wait();
            worker_release.wait();
            payload
        });

        payload_ready.wait();
        {
            let mut runtime = state
                .runtime
                .try_lock()
                .expect("terminal input must not wait for persistence I/O");
            runtime
                .pending_input
                .insert("one".into(), b"df -h\r".to_vec());
        }
        release_io.wait();

        let (_, tabs) = worker.join().unwrap();
        assert_eq!(tabs.len(), 1);
        assert_eq!(
            state
                .runtime
                .lock()
                .unwrap()
                .pending_input
                .get("one")
                .unwrap(),
            b"df -h\r"
        );
    }

    #[test]
    fn terminal_writer_queues_input_without_waiting_and_preserves_fifo_bytes() {
        let entered = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));
        let output = Arc::new(Mutex::new(Vec::new()));
        let (input, queued_input) = mpsc::channel();
        let worker = start_terminal_writer(
            Box::new(BlockingWriter {
                entered: Arc::clone(&entered),
                release: Arc::clone(&release),
                output: Arc::clone(&output),
                block_first_write: true,
            }),
            queued_input,
            |_| panic!("terminal writer unexpectedly failed"),
        );
        let paste = "php -r 'echo ’;'".repeat(512).into_bytes();

        input.send(paste.clone()).unwrap();
        entered.wait();
        input
            .send(b"\rordinary typing".to_vec())
            .expect("input enqueue must not wait for the blocked PTY writer");
        release.wait();
        drop(input);
        worker.join().unwrap();

        let mut expected = paste;
        expected.extend_from_slice(b"\rordinary typing");
        assert_eq!(*output.lock().unwrap(), expected);
    }

    #[test]
    fn terminal_writer_reports_io_errors_and_stops_accepting_input() {
        let (input, queued_input) = mpsc::channel();
        let (errors, reported_errors) = mpsc::sync_channel(1);
        let worker = start_terminal_writer(Box::new(FailingWriter), queued_input, move |message| {
            errors.send(message).unwrap();
        });

        input.send(b"large paste".to_vec()).unwrap();
        assert_eq!(
            reported_errors
                .recv_timeout(Duration::from_secs(1))
                .unwrap(),
            "writer failed"
        );
        worker.join().unwrap();
        assert!(input.send(b"after failure".to_vec()).is_err());
    }

    #[test]
    fn sqlite_write_failure_leaves_the_last_persisted_layout_intact() {
        let mut db = SqliteConnection::open_in_memory().unwrap();
        init_terminal_schema(&db).unwrap();
        db.execute("INSERT INTO terminal_tabs (id, title, position, created_at, updated_at) VALUES ('saved', 'Saved', 0, 1, 1)", []).unwrap();
        db.pragma_update(None, "query_only", true).unwrap();
        let tabs = vec![TerminalTab::new("memory".into(), "Memory".into())];

        assert!(persist_tabs_to_db(&mut db, &tabs).is_err());

        let saved_ids = db
            .prepare("SELECT id FROM terminal_tabs ORDER BY position")
            .unwrap()
            .query_map([], |row| row.get::<_, String>(0))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        assert_eq!(saved_ids, vec!["saved"]);
    }

    #[test]
    fn workspace_snapshot_serializes_the_degraded_persistence_flag() {
        let mut runtime = runtime(&["one"], "one");
        runtime.persistence_degraded = true;
        let json = serde_json::to_value(snapshot_from_runtime(&runtime)).unwrap();

        assert_eq!(json["terminalPersistenceDegraded"], true);
    }

    #[test]
    fn restricts_ai_session_terminal_commands_to_supported_surfaces() {
        assert!(quick_capture_label_allowed("quick-capture"));
        assert!(ai_session_terminal_label_allowed("quick-capture"));
        assert!(ai_session_terminal_label_allowed(MAIN_WEBVIEW_LABEL));
        assert!(!ai_session_terminal_label_allowed(TAB_BAR_WEBVIEW_LABEL));
        assert!(!ai_session_terminal_label_allowed(TERMINAL_WEBVIEW_LABEL));
    }

    #[test]
    fn validates_ai_session_terminal_commands() {
        assert_eq!(
            ai_session_terminal_command("codex", "thread-1").unwrap(),
            "codex resume thread-1\r"
        );
        assert_eq!(
            ai_session_terminal_command("claude", "session_1").unwrap(),
            "claude --resume session_1\r"
        );
        assert_eq!(
            ai_session_terminal_command("other", "session-1").unwrap_err(),
            "Unsupported AI session provider."
        );
        assert_eq!(
            ai_session_terminal_command("codex", "bad; command").unwrap_err(),
            "Invalid AI session identifier."
        );
    }

    #[cfg(not(windows))]
    #[test]
    fn quotes_ai_prompt_terminal_commands_without_shell_interpolation() {
        let prompt = "line 1\n' \"$HOME\" `touch bad` $(whoami) ; & | ü";
        assert_eq!(
            ai_prompt_terminal_command("codex", prompt).unwrap(),
            "codex 'line 1\n'\"'\"' \"$HOME\" `touch bad` $(whoami) ; & | ü'\r"
        );
        assert_eq!(
            ai_prompt_terminal_command("other", prompt).unwrap_err(),
            "Unsupported AI Prompt agent."
        );
        assert_eq!(
            ai_prompt_terminal_command("claude", "bad\0prompt").unwrap_err(),
            "AI Prompt text contains an unsupported null character."
        );
    }

    #[test]
    fn parses_processes_and_recognizes_codex_cli_commands() {
        let processes = parse_process_list(
            "  10 1 -fish\n  20 10 codex\n  30 10 node /opt/codex.js resume thread-1\n",
        );
        assert_eq!(processes.len(), 3);
        assert_eq!(processes[1].parent_process_id, 10);
        assert!(codex_cli_command(&processes[1].command));
        assert!(codex_cli_command(&processes[2].command));
        assert!(!codex_cli_command("/opt/codex-code-mode-host"));
    }

    #[test]
    fn matches_only_codex_rollout_paths_for_the_exact_session_suffix() {
        let matching = Path::new(
            "/Users/test/.codex/sessions/2026/08/03/rollout-2026-08-03T09-03-14-thread-1.jsonl",
        );
        assert_eq!(
            codex_rollout_session_id(matching).as_deref(),
            Some("thread-1")
        );
        assert_eq!(
            codex_rollout_session_id(Path::new("/tmp/rollout-2026-08-03T09-03-14-thread-1.jsonl")),
            None
        );
    }

    #[test]
    fn finds_a_matching_codex_process_below_the_preferred_pane_shell() {
        let panes = vec![
            PaneProcess {
                tab_id: "active".into(),
                pane_id: "active-pane".into(),
                process_id: 10,
            },
            PaneProcess {
                tab_id: "other".into(),
                pane_id: "other-pane".into(),
                process_id: 40,
            },
        ];
        let processes = parse_process_list(
            "10 1 -fish\n20 10 codex\n40 1 -fish\n50 40 codex resume thread-1\n",
        );
        let rollout = || {
            vec![PathBuf::from(
                "/home/test/.codex/sessions/2026/08/03/rollout-2026-08-03T09-03-14-thread-1.jsonl",
            )]
        };
        let preferred = find_matching_ai_pane(
            &panes,
            &processes,
            "codex",
            "thread-1",
            |_| rollout(),
            |_| None,
        )
        .unwrap();
        assert_eq!(preferred.pane_id, "active-pane");

        let found = find_matching_ai_pane(
            &panes,
            &processes,
            "codex",
            "thread-1",
            |process_id| (process_id == 50).then(&rollout).unwrap_or_default(),
            |_| None,
        )
        .unwrap();
        assert_eq!(found.pane_id, "other-pane");
    }

    #[test]
    fn recognizes_claude_cli_commands_and_exact_session_arguments() {
        assert!(claude_cli_command("claude --resume session-1"));
        assert!(claude_cli_command(
            "node /opt/@anthropic-ai/claude-code/cli.js --session-id session-1"
        ));
        assert!(claude_cli_command(
            "/home/test/.local/share/claude/versions/2.1.0 -r session-1"
        ));
        assert!(!claude_cli_command(
            "/Applications/Claude.app/Contents/MacOS/Claude"
        ));

        assert_eq!(
            claude_command_session_ids("claude --resume session-1"),
            vec!["session-1"]
        );
        assert_eq!(
            claude_command_session_ids("claude --session-id=session-1"),
            vec!["session-1"]
        );
        assert!(!claude_command_session_ids("claude --resume session-10")
            .iter()
            .any(|session_id| session_id == "session-1"));
    }

    #[test]
    fn reads_live_claude_session_registry_entries_for_the_exact_process() {
        let content = r#"{"pid":22926,"sessionId":"session-1","status":"idle"}"#;
        assert_eq!(
            parse_claude_live_session(content, 22926).as_deref(),
            Some("session-1")
        );
        assert_eq!(parse_claude_live_session(content, 22927), None);
        assert_eq!(parse_claude_live_session("not json", 22926), None);
    }

    #[test]
    fn matches_only_exact_claude_transcript_paths() {
        let matching = Path::new("/home/test/.claude/projects/-work-app/session-1.jsonl");
        assert_eq!(
            claude_transcript_session_id(matching).as_deref(),
            Some("session-1")
        );
        assert_eq!(
            claude_transcript_session_id(Path::new("/home/test/.claude/session-1.jsonl")),
            None
        );
    }

    #[test]
    fn finds_a_matching_claude_process_by_resume_argument_or_transcript() {
        let panes = vec![
            PaneProcess {
                tab_id: "resumed".into(),
                pane_id: "resumed-pane".into(),
                process_id: 10,
            },
            PaneProcess {
                tab_id: "original".into(),
                pane_id: "original-pane".into(),
                process_id: 40,
            },
        ];
        let processes = parse_process_list(
            "10 1 -fish\n20 10 claude --resume session-1\n40 1 -fish\n50 40 claude\n",
        );
        let resumed = find_matching_ai_pane(
            &panes,
            &processes,
            "claude",
            "session-1",
            |_| Vec::new(),
            |_| None,
        )
        .unwrap();
        assert_eq!(resumed.pane_id, "resumed-pane");

        let original = find_matching_ai_pane(
            &panes,
            &processes,
            "claude",
            "session-2",
            |_| Vec::new(),
            |process_id| (process_id == 50).then(|| "session-2".to_string()),
        )
        .unwrap();
        assert_eq!(original.pane_id, "original-pane");
    }

    #[test]
    fn maps_all_matching_ai_panes_to_unique_tabs_in_visible_order() {
        let panes = vec![
            PaneProcess {
                tab_id: "tab-a".into(),
                pane_id: "codex-pane".into(),
                process_id: 10,
            },
            PaneProcess {
                tab_id: "tab-a".into(),
                pane_id: "claude-split-pane".into(),
                process_id: 40,
            },
            PaneProcess {
                tab_id: "tab-b".into(),
                pane_id: "unmatched-pane".into(),
                process_id: 70,
            },
            PaneProcess {
                tab_id: "tab-c".into(),
                pane_id: "duplicate-codex-pane".into(),
                process_id: 100,
            },
        ];
        let processes = parse_process_list(
            "10 1 -fish\n20 10 codex\n40 1 -fish\n50 40 claude --resume session-2\n70 1 -fish\n80 70 codex\n100 1 -fish\n110 100 codex\n",
        );
        let targets = HashSet::from([
            ("codex".to_string(), "thread-1".to_string()),
            ("claude".to_string(), "session-2".to_string()),
        ]);
        let matching = find_matching_ai_panes(
            &panes,
            &processes,
            &targets,
            |process_id| {
                match process_id {
                20 | 110 => vec![PathBuf::from(
                    "/home/test/.codex/sessions/2026/08/03/rollout-2026-08-03T09-03-14-thread-1.jsonl",
                )],
                80 => vec![PathBuf::from(
                    "/home/test/.codex/sessions/2026/08/03/rollout-2026-08-03T09-03-14-idle.jsonl",
                )],
                _ => Vec::new(),
            }
            },
            |_| None,
        );

        assert_eq!(matching.len(), 3);
        assert_eq!(
            matching_tab_ids_in_order(matching, &["tab-b".into(), "tab-a".into(), "tab-c".into()],),
            vec!["tab-a", "tab-c"]
        );
        assert!(
            find_matching_ai_panes(&panes, &[], &targets, |_| Vec::new(), |_| None,).is_empty()
        );
    }

    #[test]
    fn resolves_existing_terminal_paths_relative_to_cwd_and_home() {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("devcrashflash-terminal-links-{suffix}"));
        let cwd = root.join("project");
        let home = root.join("home");
        std::fs::create_dir_all(cwd.join("src")).unwrap();
        std::fs::create_dir_all(&home).unwrap();
        std::fs::write(cwd.join("src/app.js"), "export default true;").unwrap();
        std::fs::write(home.join("notes.md"), "notes").unwrap();

        assert_eq!(
            resolve_terminal_path(&cwd, &home, "src/app.js"),
            Some(cwd.join("src/app.js").canonicalize().unwrap())
        );
        assert_eq!(
            resolve_terminal_path(&cwd, &home, "./src"),
            Some(cwd.join("src").canonicalize().unwrap())
        );
        assert_eq!(
            resolve_terminal_path(&cwd, &home, "~/notes.md"),
            Some(home.join("notes.md").canonicalize().unwrap())
        );
        assert_eq!(
            resolve_terminal_path(&cwd, &home, cwd.join("src/app.js").to_str().unwrap()),
            Some(cwd.join("src/app.js").canonicalize().unwrap())
        );
        assert_eq!(resolve_terminal_path(&cwd, &home, "missing.txt"), None);
        assert_eq!(resolve_terminal_path(&cwd, &home, "bad\npath"), None);

        #[cfg(unix)]
        assert_eq!(resolve_terminal_path(&cwd, &home, "/dev/null"), None);

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(cwd.join("src/app.js"), cwd.join("linked.js")).unwrap();
            assert_eq!(
                resolve_terminal_path(&cwd, &home, "linked.js"),
                Some(cwd.join("src/app.js").canonicalize().unwrap())
            );
        }

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn snapshot_always_pins_main_first() {
        let snapshot = snapshot_from_runtime(&runtime(&["one", "two"], "two"));
        assert_eq!(snapshot.tabs[0].id, MAIN_TAB_ID);
        assert!(!snapshot.tabs[0].closable);
        assert_eq!(snapshot.tabs[1].id, "one");
    }

    #[test]
    fn terminal_workspace_label_is_stable_and_scoped() {
        assert!(management_label_allowed("main-content"));
        assert!(management_label_allowed("tab-bar"));
        assert!(management_label_allowed("terminal-workspace"));
        assert!(!management_label_allowed("terminal-tab-42"));
        assert!(!management_label_allowed("quick-capture"));
        assert_eq!(active_content_webview_label(MAIN_TAB_ID), "main-content");
        assert_eq!(
            active_content_webview_label("terminal-tab-42"),
            "terminal-workspace"
        );
    }

    #[test]
    fn window_title_includes_the_cargo_package_version() {
        assert_eq!(
            app_window_title(),
            format!("Station by DevCrashFlash ({})", env!("CARGO_PKG_VERSION"))
        );
    }

    #[test]
    fn reorders_terminals_only_with_a_complete_unique_id_set() {
        let mut runtime = runtime(&["one", "two", "three"], "two");
        reorder_runtime_tabs(&mut runtime, &["three".into(), "one".into(), "two".into()]).unwrap();
        assert_eq!(
            runtime
                .tabs
                .iter()
                .map(|tab| tab.id.as_str())
                .collect::<Vec<_>>(),
            vec!["three", "one", "two"]
        );
        assert!(reorder_runtime_tabs(&mut runtime, &["one".into()]).is_err());
    }

    #[test]
    fn close_fallback_selects_the_left_terminal_or_main() {
        let runtime = runtime(&["one", "two"], "two");
        assert_eq!(active_after_close(&runtime.tabs[..1], 1), "one");
        assert_eq!(active_after_close(&runtime.tabs[1..], 0), MAIN_TAB_ID);
    }

    #[test]
    fn splits_only_the_target_and_collapses_to_its_sibling() {
        let mut root = PaneNode::pane("one", "~", Some("/tmp".into()));
        assert!(root.replace_pane_with_split(
            "one",
            "split-a".into(),
            SplitAxis::Columns,
            PaneNode::pane("two", "~", Some("/tmp".into()))
        ));
        assert!(root.replace_pane_with_split(
            "two",
            "split-b".into(),
            SplitAxis::Rows,
            PaneNode::pane("three", "~", None)
        ));
        assert_eq!(root.pane_count(), 3);
        let (root, focus) = root.remove_pane("three");
        let root = root.unwrap();
        assert_eq!(root.pane_count(), 2);
        assert_eq!(focus.as_deref(), Some("two"));
    }

    #[test]
    fn moves_panes_to_each_side_of_a_nested_target() {
        for (position, expected_axis, source_first) in [
            ("left", SplitAxis::Columns, true),
            ("right", SplitAxis::Columns, false),
            ("top", SplitAxis::Rows, true),
            ("bottom", SplitAxis::Rows, false),
        ] {
            let mut root = PaneNode::pane("one", "One", None);
            root.replace_pane_with_split(
                "one",
                "outer".into(),
                SplitAxis::Columns,
                PaneNode::pane("two", "Two", None),
            );
            root.replace_pane_with_split(
                "two",
                "inner".into(),
                SplitAxis::Rows,
                PaneNode::pane("three", "Three", None),
            );

            let (axis, insert_first) = parse_pane_position(position).unwrap();
            root.move_pane("one", "three", "moved".into(), axis, insert_first)
                .unwrap();

            assert_eq!(root.pane_count(), 3);
            let PaneNode::Split { second, .. } = &root else {
                panic!("the surviving inner split should become the root")
            };
            let PaneNode::Split {
                split_id,
                axis,
                ratio,
                first,
                second,
            } = second.as_ref()
            else {
                panic!("the source should be inserted beside the target")
            };
            assert_eq!(split_id, "moved");
            assert_eq!(*axis, expected_axis);
            assert_eq!(*ratio, 0.5);
            let mut ids = Vec::new();
            first.pane_ids(&mut ids);
            second.pane_ids(&mut ids);
            assert_eq!(
                ids,
                if source_first {
                    vec!["one".to_string(), "three".to_string()]
                } else {
                    vec!["three".to_string(), "one".to_string()]
                }
            );
        }
    }

    #[test]
    fn moving_a_sibling_can_reverse_the_split_order() {
        let mut root = PaneNode::pane("one", "One", None);
        root.replace_pane_with_split(
            "one",
            "original".into(),
            SplitAxis::Columns,
            PaneNode::pane("two", "Two", None),
        );
        root.move_pane("one", "two", "reversed".into(), SplitAxis::Columns, false)
            .unwrap();
        let mut ids = Vec::new();
        root.pane_ids(&mut ids);
        assert_eq!(ids, vec!["two", "one"]);
    }

    #[test]
    fn pane_moves_reject_invalid_sources_and_targets() {
        let mut root = PaneNode::pane("one", "One", None);
        root.replace_pane_with_split(
            "one",
            "split".into(),
            SplitAxis::Columns,
            PaneNode::pane("two", "Two", None),
        );
        assert!(root
            .move_pane("one", "one", "new".into(), SplitAxis::Rows, true)
            .is_err());
        assert!(root
            .move_pane("missing", "two", "new".into(), SplitAxis::Rows, true)
            .is_err());
        assert!(root
            .move_pane("one", "missing", "new".into(), SplitAxis::Rows, true)
            .is_err());
        assert!(parse_pane_position("center").is_err());
    }

    #[test]
    fn moved_layout_round_trips_through_persistence_json() {
        let mut tab = TerminalTab::new("tab".into(), "First".into());
        tab.root.replace_pane_with_split(
            "tab",
            "split".into(),
            SplitAxis::Columns,
            PaneNode::pane("second", "Second", Some("/tmp".into())),
        );
        tab.root
            .move_pane("tab", "second", "moved".into(), SplitAxis::Rows, false)
            .unwrap();
        tab.focused_pane_id = "tab".into();
        let layout = tab.layout();
        let restored: TerminalLayout =
            serde_json::from_str(&serde_json::to_string(&layout).unwrap()).unwrap();
        assert_eq!(restored, layout);
        assert_eq!(restored.focused_pane_id, "tab");
    }

    #[test]
    fn snapshot_uses_focused_title_and_aggregate_running_state() {
        let mut tab = TerminalTab::new("tab".into(), "first".into());
        tab.root.replace_pane_with_split(
            "tab",
            "split".into(),
            SplitAxis::Columns,
            PaneNode::pane("second", "Second", None),
        );
        tab.focused_pane_id = "second".into();
        let PaneNode::Pane { running, .. } = tab.root.find_pane_mut("tab").unwrap() else {
            unreachable!()
        };
        *running = true;
        let snapshot = tab.snapshot();
        assert_eq!(snapshot.title, "Second");
        assert!(snapshot.running);
        assert_eq!(snapshot.exit_code, None);
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn terminal_locale_defaults_to_utf8_and_honors_locale_precedence() {
        for (inherited, expected) in [
            ([None, None, None], [Some("en_US.UTF-8"), None, None]),
            (
                [Some(""), Some(""), Some("")],
                [Some("en_US.UTF-8"), Some(""), Some("")],
            ),
            ([Some("C"), None, None], [Some("en_US.UTF-8"), None, None]),
            (
                [Some("de_AT.UTF-8"), None, None],
                [Some("de_AT.UTF-8"), None, None],
            ),
            (
                [Some("C"), Some("UTF-8"), None],
                [Some("C"), Some("UTF-8"), None],
            ),
            (
                [Some("en_US.UTF-8"), Some("POSIX"), None],
                [Some("en_US.UTF-8"), Some("en_US.UTF-8"), None],
            ),
            (
                [Some("de_AT.UTF-8"), Some("UTF-8"), Some("C")],
                [Some("de_AT.UTF-8"), Some("UTF-8"), Some("en_US.UTF-8")],
            ),
            (
                [Some("C"), Some("C"), Some("de_AT.utf8")],
                [Some("C"), Some("C"), Some("en_US.UTF-8")],
            ),
            (
                [None, None, Some("UTF-8")],
                [None, None, Some("en_US.UTF-8")],
            ),
            (
                [Some("fr_FR.ISO8859-1"), None, None],
                [Some("en_US.UTF-8"), None, None],
            ),
        ] {
            let mut command = CommandBuilder::new_default_prog();
            for (key, value) in ["LANG", "LC_CTYPE", "LC_ALL"].into_iter().zip(inherited) {
                command.env_remove(key);
                if let Some(value) = value {
                    command.env(key, value);
                }
            }
            command.env("LC_TIME", "de_AT.UTF-8");
            configure_terminal_environment(&mut command);
            for (key, value) in ["LANG", "LC_CTYPE", "LC_ALL"].into_iter().zip(expected) {
                assert_eq!(
                    command.get_env(key),
                    value.map(std::ffi::OsStr::new),
                    "{inherited:?}: {key}"
                );
            }
            assert_eq!(
                command.get_env("LC_TIME"),
                Some(std::ffi::OsStr::new("de_AT.UTF-8"))
            );

            // Check the OS's effective encoding too: macOS accepts bare UTF-8
            // for LC_CTYPE, but not LANG/LC_ALL or Linux's .utf8 spelling.
            let mut locale = std::process::Command::new("/usr/bin/locale");
            locale.env_clear().arg("charmap");
            for key in ["LANG", "LC_CTYPE", "LC_ALL"] {
                if let Some(value) = command.get_env(key) {
                    locale.env(key, value);
                }
            }
            let output = locale.output().unwrap();
            assert!(output.status.success());
            assert!(
                String::from_utf8_lossy(&output.stdout)
                    .trim()
                    .eq_ignore_ascii_case("UTF-8"),
                "{inherited:?}: {output:?}"
            );
        }
    }

    #[test]
    fn terminal_environment_is_normalized_without_dropping_unrelated_values() {
        let mut command = CommandBuilder::new_default_prog();
        command.env("PATH", "/parent/terminal/bin:/usr/bin");
        command.env("SHELL", "/parent/terminal/shell");
        command.env("SSH_AUTH_SOCK", "/tmp/example-agent.sock");
        for variable in [
            "NO_COLOR",
            "CLICOLOR",
            "CLICOLOR_FORCE",
            "FORCE_COLOR",
            "TERM_PROGRAM",
            "TERM_PROGRAM_VERSION",
            "TERM_SESSION_ID",
            "COLORFGBG",
            "LC_TERMINAL",
            "LC_TERMINAL_VERSION",
            "ITERM_SESSION_ID",
            "ITERM_PROFILE",
        ] {
            command.env(variable, "inherited");
        }

        configure_terminal_environment(&mut command);

        assert_eq!(
            command.get_env("TERM"),
            Some(std::ffi::OsStr::new("xterm-256color"))
        );
        assert_eq!(
            command.get_env("COLORTERM"),
            Some(std::ffi::OsStr::new("truecolor"))
        );
        assert_eq!(command.get_env("NO_COLOR"), None);
        assert_eq!(command.get_env("CLICOLOR"), None);
        assert_eq!(command.get_env("CLICOLOR_FORCE"), None);
        assert_eq!(command.get_env("FORCE_COLOR"), None);
        assert_eq!(
            command.get_env("SSH_AUTH_SOCK"),
            Some(std::ffi::OsStr::new("/tmp/example-agent.sock"))
        );

        #[cfg(any(target_os = "macos", target_os = "linux"))]
        {
            assert_eq!(
                command.get_env("PATH"),
                Some(std::ffi::OsStr::new(TERMINAL_BASE_PATH))
            );
            assert_eq!(command.get_env("SHELL"), None);
            for variable in [
                "TERM_PROGRAM",
                "TERM_PROGRAM_VERSION",
                "TERM_SESSION_ID",
                "COLORFGBG",
                "LC_TERMINAL",
                "LC_TERMINAL_VERSION",
                "ITERM_SESSION_ID",
                "ITERM_PROFILE",
            ] {
                assert_eq!(command.get_env(variable), None, "{variable} was preserved");
            }
        }

        #[cfg(windows)]
        {
            assert_eq!(
                command.get_env("PATH"),
                Some(std::ffi::OsStr::new("/parent/terminal/bin:/usr/bin"))
            );
            assert_eq!(
                command.get_env("SHELL"),
                Some(std::ffi::OsStr::new("/parent/terminal/shell"))
            );
        }
    }

    #[test]
    fn terminal_directory_settings_support_defaults_home_expansion_and_absolute_paths() {
        let home = std::env::temp_dir();
        assert_eq!(normalize_terminal_directory(&home, None).unwrap(), None);
        assert_eq!(
            normalize_terminal_directory(&home, Some("  ".into())).unwrap(),
            None
        );
        assert_eq!(
            normalize_terminal_directory(&home, Some("~".into())).unwrap(),
            Some(home.to_string_lossy().into_owned())
        );
        assert_eq!(
            normalize_terminal_directory(&home, Some(home.to_string_lossy().into_owned())).unwrap(),
            Some(home.to_string_lossy().into_owned())
        );
        assert!(normalize_terminal_directory(&home, Some("relative/path".into())).is_err());
    }

    #[test]
    fn inactive_pane_opacity_uses_a_default_and_clamps_saved_values() {
        let db = SqliteConnection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );",
        )
        .unwrap();

        assert_eq!(inactive_pane_opacity(&db), DEFAULT_INACTIVE_PANE_OPACITY);

        set_app_setting(&db, INACTIVE_PANE_OPACITY_SETTING_KEY, Some("0.5")).unwrap();
        assert_eq!(inactive_pane_opacity(&db), 0.5);

        set_app_setting(&db, INACTIVE_PANE_OPACITY_SETTING_KEY, Some("0.1")).unwrap();
        assert_eq!(inactive_pane_opacity(&db), 0.2);

        set_app_setting(&db, INACTIVE_PANE_OPACITY_SETTING_KEY, Some("invalid")).unwrap();
        assert_eq!(inactive_pane_opacity(&db), DEFAULT_INACTIVE_PANE_OPACITY);
    }

    #[test]
    fn copy_on_selection_defaults_to_enabled_and_reads_saved_booleans() {
        let db = SqliteConnection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );",
        )
        .unwrap();

        assert!(copy_on_selection(&db));
        set_app_setting(&db, COPY_ON_SELECTION_SETTING_KEY, Some("false")).unwrap();
        assert!(!copy_on_selection(&db));
        set_app_setting(&db, COPY_ON_SELECTION_SETTING_KEY, Some("true")).unwrap();
        assert!(copy_on_selection(&db));
        set_app_setting(&db, COPY_ON_SELECTION_SETTING_KEY, Some("invalid")).unwrap();
        assert!(copy_on_selection(&db));
    }

    #[test]
    fn terminal_typography_settings_use_defaults_and_clamp_saved_values() {
        let db = SqliteConnection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );",
        )
        .unwrap();

        assert_eq!(
            terminal_number_setting(&db, FONT_SIZE_SETTING_KEY, DEFAULT_FONT_SIZE, 8.0, 32.0),
            DEFAULT_FONT_SIZE
        );
        assert_eq!(terminal_line_height(&db), DEFAULT_LINE_HEIGHT);
        assert_eq!(terminal_horizontal_spacing(&db), DEFAULT_HORIZONTAL_SPACING);

        set_app_setting(&db, FONT_FAMILY_SETTING_KEY, Some("JetBrains Mono")).unwrap();
        set_app_setting(&db, FONT_SIZE_SETTING_KEY, Some("48")).unwrap();
        set_app_setting(&db, LINE_HEIGHT_SETTING_KEY, Some("1.2")).unwrap();
        set_app_setting(&db, HORIZONTAL_SPACING_SETTING_KEY, Some("1.2")).unwrap();
        assert_eq!(
            terminal_number_setting(&db, FONT_SIZE_SETTING_KEY, DEFAULT_FONT_SIZE, 8.0, 32.0),
            32.0
        );
        assert_eq!(terminal_line_height(&db), 120.0);
        assert_eq!(terminal_horizontal_spacing(&db), 120.0);
        set_app_setting(&db, LINE_HEIGHT_SETTING_KEY, Some("175")).unwrap();
        assert_eq!(terminal_line_height(&db), 175.0);
    }

    #[test]
    fn terminal_scrollback_uses_a_default_and_clamps_saved_values() {
        let db = SqliteConnection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );",
        )
        .unwrap();

        assert_eq!(terminal_scrollback_lines(&db), DEFAULT_SCROLLBACK_LINES);
        set_app_setting(&db, SCROLLBACK_LINES_SETTING_KEY, Some("0")).unwrap();
        assert_eq!(terminal_scrollback_lines(&db), 0);
        set_app_setting(&db, SCROLLBACK_LINES_SETTING_KEY, Some("25000")).unwrap();
        assert_eq!(terminal_scrollback_lines(&db), 25_000);
        set_app_setting(&db, SCROLLBACK_LINES_SETTING_KEY, Some("200000")).unwrap();
        assert_eq!(terminal_scrollback_lines(&db), MAX_SCROLLBACK_LINES);
        set_app_setting(&db, SCROLLBACK_LINES_SETTING_KEY, Some("invalid")).unwrap();
        assert_eq!(terminal_scrollback_lines(&db), DEFAULT_SCROLLBACK_LINES);
    }

    #[test]
    fn terminal_shortcuts_fall_back_per_field_and_reject_conflicts() {
        let db = SqliteConnection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );",
        )
        .unwrap();
        set_app_setting(
            &db,
            SHORTCUTS_SETTING_KEY,
            Some(r#"{"splitColumns":"Alt+KeyS","search":"KeyF","zoomOut":42}"#),
        )
        .unwrap();
        let shortcuts = terminal_shortcuts(&db);
        assert_eq!(shortcuts.split_columns, "Alt+KeyS");
        assert_eq!(shortcuts.search, TerminalShortcuts::default().search);
        assert_eq!(shortcuts.zoom_out, TerminalShortcuts::default().zoom_out);
        assert_eq!(
            shortcuts.focus_pane_left,
            TerminalShortcuts::default().focus_pane_left
        );

        set_app_setting(
            &db,
            SHORTCUTS_SETTING_KEY,
            Some(r#"{"search":"CommandOrControl+KeyS"}"#),
        )
        .unwrap();
        let migrated = terminal_shortcuts(&db);
        assert_eq!(migrated.search, "CommandOrControl+KeyS");
        assert_eq!(migrated.quickstart, "CommandOrControl+Shift+KeyS");
        assert!(validate_terminal_shortcuts(&migrated).is_ok());

        let legacy_shortcuts: TerminalShortcuts = serde_json::from_str(
            r#"{"splitColumns":"Control+KeyD","splitRows":"Control+Shift+KeyD","search":"Control+KeyF","clear":"Super+KeyK","zoomIn":"Control+Equal","zoomOut":"Control+Minus"}"#,
        )
        .unwrap();
        assert_eq!(
            legacy_shortcuts.focus_pane_down,
            TerminalShortcuts::default().focus_pane_down
        );
        #[cfg(target_os = "macos")]
        assert_eq!(legacy_shortcuts.focus_pane_left, "Super+Alt+ArrowLeft");
        #[cfg(not(target_os = "macos"))]
        assert_eq!(legacy_shortcuts.focus_pane_left, "Alt+ArrowLeft");

        let mut duplicate = TerminalShortcuts::default();
        duplicate.search = duplicate.split_columns.clone();
        assert!(validate_terminal_shortcuts(&duplicate)
            .unwrap_err()
            .contains("same shortcut"));

        let mut reserved = TerminalShortcuts::default();
        reserved.search = "CommandOrControl+KeyW".into();
        assert!(validate_terminal_shortcuts(&reserved)
            .unwrap_err()
            .contains("cannot replace"));
    }

    #[test]
    fn detached_output_buffer_is_bounded_and_reports_truncation_once() {
        let mut buffer = DetachedOutputBuffer::default();
        let chunk = vec![b'x'; MAX_DETACHED_OUTPUT_BYTES / 2 + 1];
        buffer.push(chunk.clone());
        buffer.push(chunk);
        assert!(buffer.byte_len <= MAX_DETACHED_OUTPUT_BYTES);
        assert!(buffer.truncated);

        let (truncated, chunks) = buffer.take();
        assert!(truncated);
        assert!(chunks.iter().map(Vec::len).sum::<usize>() <= MAX_DETACHED_OUTPUT_BYTES);
        assert_eq!(buffer.byte_len, 0);
        assert!(!buffer.truncated);

        buffer.push(b"next".to_vec());
        let (truncated, chunks) = buffer.take();
        assert!(!truncated);
        assert_eq!(
            chunks.into_iter().collect::<Vec<_>>(),
            vec![b"next".to_vec()]
        );
    }

    #[test]
    fn detached_output_keeps_the_tail_of_a_single_oversized_chunk() {
        let mut buffer = DetachedOutputBuffer::default();
        let mut chunk = vec![b'a'; MAX_DETACHED_OUTPUT_BYTES + 7];
        chunk[MAX_DETACHED_OUTPUT_BYTES + 6] = b'z';
        buffer.push(chunk);
        let (truncated, chunks) = buffer.take();
        let retained = chunks.into_iter().next().unwrap();
        assert!(truncated);
        assert_eq!(retained.len(), MAX_DETACHED_OUTPUT_BYTES);
        assert_eq!(retained.last(), Some(&b'z'));
    }

    fn font_candidate(
        family: &str,
        weight: u16,
        italic: bool,
        monospaced: bool,
    ) -> FontFaceCandidate {
        FontFaceCandidate {
            family: family.to_string(),
            postscript_name: format!(
                "{family}-{weight}-{}",
                if italic { "Italic" } else { "Normal" }
            ),
            weight,
            italic,
            monospaced,
        }
    }

    #[test]
    fn terminal_font_catalog_filters_groups_deduplicates_and_orders_styles() {
        let catalog = font_catalog_from_candidates([
            font_candidate("Proportional", 400, false, false),
            font_candidate("Example Mono", 100, true, true),
            font_candidate("Example Mono", 100, false, true),
            font_candidate("Example Mono", 400, false, true),
            font_candidate("Example Mono", 400, false, true),
            font_candidate("Alpha Mono", 700, false, true),
        ]);

        assert_eq!(catalog.len(), 2);
        assert_eq!(catalog[0].family, "Alpha Mono");
        assert_eq!(catalog[1].family, "Example Mono");
        assert_eq!(catalog[1].styles.len(), 3);
        assert_eq!(catalog[1].styles[0].label, "Regular");
        assert_eq!(catalog[1].styles[1].label, "Thin");
        assert_eq!(catalog[1].styles[2].label, "Thin Italic");
    }

    #[test]
    fn terminal_font_selection_migrates_legacy_lists_and_falls_back_safely() {
        let catalog = font_catalog_from_candidates([
            font_candidate("Alpha Mono", 300, false, true),
            font_candidate("Menlo", 400, false, true),
            font_candidate("Menlo", 700, true, true),
        ]);

        assert_eq!(
            resolve_font_selection(
                &catalog,
                Some("Missing, 'Menlo', monospace"),
                Some(700),
                Some("italic"),
            ),
            (
                "Menlo".to_string(),
                Some("Menlo-700-Italic".to_string()),
                700,
                "italic".to_string()
            )
        );
        assert_eq!(
            resolve_font_selection(&catalog, Some("Removed Mono"), Some(900), Some("normal")),
            (
                "Menlo".to_string(),
                Some("Menlo-400-Normal".to_string()),
                400,
                "normal".to_string()
            )
        );
    }

    #[test]
    fn terminal_font_validation_rejects_unavailable_families_and_styles() {
        let catalog = font_catalog_from_candidates([
            font_candidate("Example Mono", 400, false, true),
            font_candidate("Example Mono", 100, true, true),
        ]);

        assert!(validate_font_selection(&catalog, "Missing", 400, "normal").is_err());
        assert!(validate_font_selection(&catalog, "Example Mono", 100, "normal").is_err());
        assert!(validate_font_selection(&catalog, "Example Mono", 100, "oblique").is_err());
        assert_eq!(
            validate_font_selection(&catalog, "Example Mono", 100, "italic").unwrap(),
            (
                "Example Mono".to_string(),
                Some("Example Mono-100-Italic".to_string()),
                100,
                "italic".to_string(),
            )
        );
    }

    #[test]
    fn close_on_exit_setting_clears_restored_terminal_tabs() {
        let db = SqliteConnection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE app_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at INTEGER NOT NULL
            );",
        )
        .unwrap();
        init_terminal_schema(&db).unwrap();
        db.execute("INSERT INTO terminal_tabs (id, title, position, created_at, updated_at) VALUES ('one', '~', 0, 1, 1)", []).unwrap();

        assert!(!close_terminals_on_app_exit(&db));
        assert_eq!(
            initialize_state(&db)
                .unwrap()
                .runtime
                .into_inner()
                .unwrap()
                .tabs
                .len(),
            1
        );

        set_app_setting(&db, CLOSE_TERMINALS_ON_APP_EXIT_SETTING_KEY, Some("true")).unwrap();
        let state = initialize_state(&db).unwrap();
        assert!(state.runtime.into_inner().unwrap().tabs.is_empty());
        let count: i64 = db
            .query_row("SELECT COUNT(*) FROM terminal_tabs", [], |row| row.get(0))
            .unwrap();
        assert_eq!(count, 0);
    }

    #[test]
    fn legacy_schema_migrates_and_restores_a_single_pane() {
        let db = SqliteConnection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE terminal_tabs (id TEXT PRIMARY KEY, title TEXT NOT NULL, position INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);").unwrap();
        db.execute("INSERT INTO terminal_tabs (id, title, position, created_at, updated_at) VALUES ('two', 'Second', 1, 1, 1), ('one', 'First', 0, 1, 1)", []).unwrap();
        init_terminal_schema(&db).unwrap();
        let loaded = load_runtime(&db).unwrap();
        assert_eq!(
            loaded
                .tabs
                .iter()
                .map(|tab| tab.id.as_str())
                .collect::<Vec<_>>(),
            vec!["one", "two"]
        );
        assert_eq!(loaded.tabs[0].focused_pane_id, "one");
        assert_eq!(loaded.tabs[0].root.pane_count(), 1);
        assert_eq!(loaded.active_tab_id, MAIN_TAB_ID);
    }

    #[test]
    fn serialized_layout_restores_nested_panes_and_resets_lifecycle() {
        let db = SqliteConnection::open_in_memory().unwrap();
        init_terminal_schema(&db).unwrap();
        let mut tab = TerminalTab::new("tab".into(), "~".into());
        tab.root.replace_pane_with_split(
            "tab",
            "split".into(),
            SplitAxis::Columns,
            PaneNode::pane("pane", "Other", Some("/tmp".into())),
        );
        tab.focused_pane_id = "pane".into();
        let PaneNode::Pane { running, .. } = tab.root.find_pane_mut("pane").unwrap() else {
            unreachable!()
        };
        *running = true;
        let json = serde_json::to_string(&tab.layout()).unwrap();
        db.execute("INSERT INTO terminal_tabs (id, title, position, created_at, updated_at, layout_json) VALUES ('tab', 'Other', 0, 1, 1, ?1)", [json]).unwrap();
        let loaded = load_runtime(&db).unwrap();
        assert_eq!(loaded.tabs[0].root.pane_count(), 2);
        assert_eq!(loaded.tabs[0].focused_pane_id, "pane");
        assert!(!loaded.tabs[0].root.any_running());
    }

    #[test]
    fn layout_json_uses_frontend_camel_case_pane_fields() {
        let mut tab = TerminalTab::new("tab".into(), "~".into());
        tab.root.replace_pane_with_split(
            "tab",
            "split".into(),
            SplitAxis::Columns,
            PaneNode::pane("pane", "Other", None),
        );
        tab.focused_pane_id = "pane".into();
        let json = serde_json::to_value(tab.layout()).unwrap();
        assert_eq!(json["focusedPaneId"], "pane");
        assert_eq!(json["root"]["splitId"], "split");
        assert_eq!(json["root"]["first"]["paneId"], "tab");
        assert_eq!(json["root"]["second"]["paneId"], "pane");
        assert!(json["root"].get("split_id").is_none());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn parses_macos_lsof_working_directory_records() {
        let cwd = std::env::current_dir().unwrap();
        let output = format!("p42\nfcwd\nn{}\n", cwd.display());
        assert_eq!(parse_lsof_cwd(&output), Some(cwd));
        assert_eq!(parse_lsof_cwd("p42\nfcwd\n"), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn reads_a_live_process_working_directory_on_macos() {
        let expected = std::env::current_dir().unwrap().canonicalize().unwrap();
        let actual = process_cwd(std::process::id())
            .expect("the current test process should expose its cwd")
            .canonicalize()
            .unwrap();
        assert_eq!(actual, expected);
    }
}
