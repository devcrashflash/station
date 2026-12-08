import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { formatShortcut } from "@/lib/keyboardShortcut";
import { readQuickLookShortcut, QUICK_LOOK_SHORTCUT_CHANGED_EVENT, matchesQuickLookShortcut, quickLookShortcutBinding, isFileSearchRenameShortcut } from "@/lib/fileSearchShortcuts";
import { invoke } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { ArrowLeft, ChevronDown, ChevronRight, ChevronUp, Copy, Eye, EyeOff, Folder, FolderOpen, Search } from "lucide-react";
import { Slider } from "radix-ui";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api } from "@/lib/api";
import { FileSearchFileIcon, FileSearchImagePreview } from "@/features/file-search/FileSearchFileIcon";
import { DirectoryFavoritesBar } from "@/features/file-search/DirectoryFavoritesBar";
import { DirectoryBreadcrumb } from "@/features/file-search/DirectoryBreadcrumb";
import { DIRECTORY_DRAG_TYPE } from "@/lib/directoryFavorites";
import { FileSearchContextMenu } from "@/features/file-search/FileSearchContextMenu";
import { FileTypeFilters } from "@/features/file-search/FileTypeFilters";
import { useFileSearchDrag } from "@/features/file-search/useFileSearchDrag";
import { useFileSearchVirtual } from "@/features/file-search/useFileSearchVirtual";
import { addDays, formatLocalDate } from "@/lib/activity";
import {
  replaceFileSearchEntry, validateFileSearchRename, fileSearchRenameSelectionEnd,
  removeFileSearchEntries, fileSearchSelection, fileSearchSelectionRange, fileSearchNavigationIndex,
  createFileSearchController, DEFAULT_FILE_SEARCH_EXCLUSIONS,
  emptyFileSearch, FILE_SEARCH_REQUIRED_MESSAGE, normalizeFileSearchExclusions, normalizeFileSearchQuery,
  readFileSearchExclusions, saveFileSearchExclusions, supportsFileSearch,
  fileSearchDateBounds, fileSearchTimeline, timelineDayDate, timelineDateRange,
  fileSearchTypeForEntry, formatFileSearchTimestamp, FILE_SEARCH_SORT_OPTIONS, sortFileSearchEntries, groupFileSearchEntries,
  FILE_SEARCH_SETTINGS_CHANGED_EVENT, readFileSearchStartingDirectory,
} from "@/lib/fileSearch";

// Owned by App so navigation, query, preferences, and results survive page changes.
export function useFileSearch(active, enabled = true) {
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const supported = supportsFileSearch();
  const [query, setQuery] = useState("");
  const [recursive, setRecursive] = useState(true);
  const [fileTypes, setFileTypes] = useState([]);
  const [showHidden, setShowHidden] = useState(false);
  const [sortOrder, setSortOrder] = useState("auto");
  const [exclusions, setExclusions] = useState(readFileSearchExclusions);
  const [dateRange, setDateRange] = useState({ from: "", to: "", field: "created" });
  const [dateError, setDateError] = useState("");
  const [state, setState] = useState(emptyFileSearch);
  const [directory, setDirectory] = useState(null);
  const [directoryLoading, setDirectoryLoading] = useState(false);
  const [directoryError, setDirectoryError] = useState("");
  const directoryRun = useRef(0);
  const config = useRef({ query: "", recursive: true, directory: null, exclusions });
  const controller = useRef(null);
  if (!controller.current) {
    controller.current = createFileSearchController((query, options, onProgress, signal) => api.searchFiles({ query, ...options }, { onProgress, signal }), setState);
  }
  const runSearch = useCallback(() => {
    if (!enabledRef.current) return;
    const { query, ...options } = config.current;
    if (!options.directory) return;
    try {
      const { from = "", to = "", field = "created", ...scope } = options;
      const bounds = fileSearchDateBounds(from, to);
      setDateError("");
      controller.current.setQuery(query, { ...scope, ...bounds, dateField: field });
    } catch (error) {
      controller.current.setQuery("");
      setDateError(error.message);
    }
  }, []);
  const navigate = useCallback(async (path) => {
    if (!enabledRef.current) return;
    const run = ++directoryRun.current;
    controller.current.setQuery("");
    setDirectoryLoading(true);
    setDirectoryError("");
    try {
      const next = await api.listSearchDirectory({ directory: path ?? readFileSearchStartingDirectory() });
      if (run !== directoryRun.current) return;
      config.current.directory = next.path;
      setDirectory(next);
      runSearch();
    } catch (error) {
      if (run !== directoryRun.current) return;
      setDirectoryError(error?.message || String(error));
      // A failed navigation leaves the last accessible directory selected.
      runSearch();
    } finally {
      if (run === directoryRun.current) setDirectoryLoading(false);
    }
  }, [runSearch]);
  useEffect(() => {
    const onSettingsChange = () => { void navigate(readFileSearchStartingDirectory()); };
    window.addEventListener(FILE_SEARCH_SETTINGS_CHANGED_EVENT, onSettingsChange);
    return () => window.removeEventListener(FILE_SEARCH_SETTINGS_CHANGED_EVENT, onSettingsChange);
  }, [navigate]);
  useEffect(() => {
    if (active && enabled && supported && !directory && !directoryError && !directoryLoading) void navigate();
  }, [active, enabled, supported, directory, directoryError, directoryLoading, navigate]);
  useEffect(() => {
    if (!enabled) {
      directoryRun.current += 1;
      controller.current.stop();
      setDirectoryLoading(false);
    }
  }, [enabled]);
  useEffect(() => () => {
    controller.current.dispose();
    directoryRun.current += 1;
  }, []);
  return {
    query, recursive, exclusions, directory, directoryLoading, directoryError, dateRange, dateError, fileTypes, showHidden, sortOrder, onSortOrderChange: setSortOrder,
    ...state, supported, navigate,
    onStopSearch: () => controller.current.stop(),
    onRetrySearch: runSearch,
    onRenameItem(path, entry) {
      controller.current.rename(path, entry);
      setDirectory(current => current ? { ...current, entries: replaceFileSearchEntry(current.entries, path, entry) } : current);
    },
    onRemoveItem(path) {
      controller.current.remove(path);
      setDirectory(current => current ? { ...current, entries: removeFileSearchEntries(current.entries, path) } : current);
    },
    onQueryChange(value) {
      config.current.query = value;
      setQuery(value);
      runSearch();
    },
    onRecursiveChange(value) {
      config.current.recursive = value;
      setRecursive(value);
      runSearch();
    },
    onFileTypesChange(value) {
      config.current.fileTypes = value;
      setFileTypes(value);
      runSearch();
    },
    onShowHiddenChange(value) {
      config.current.showHidden = value;
      setShowHidden(value);
      runSearch();
    },
    onDateRangeChange(value) {
      const next = { ...dateRange, ...value };
      Object.assign(config.current, next);
      setDateRange(next);
      runSearch();
    },
    onSaveExclusions(value) {
      const next = normalizeFileSearchExclusions(value);
      saveFileSearchExclusions(next);
      config.current.exclusions = next;
      setExclusions(next);
      runSearch();
    },
  };
}

function FileDateTimeline({ range, onChange, disabled, error }) {
  const today = formatLocalDate();
  const timeline = fileSearchTimeline(error ? "" : range.from, error ? "" : range.to, today);
  const active = Boolean(range.from || range.to);
  return (
    <div className="space-y-2" role="group" aria-label="File date timeline">
      <label className="sr-only" htmlFor="file-search-date-field">File date</label>
      <Select value={range.field} disabled={disabled} onValueChange={(field) => onChange({ field })}>
        <SelectTrigger id="file-search-date-field" size="sm" className="data-[size=sm]:h-7 w-full px-2 py-1 text-xs"><SelectValue /></SelectTrigger>
        <SelectContent position="popper" align="start">
          <SelectItem value="created">Date created</SelectItem>
          <SelectItem value="modified">Date modified</SelectItem>
        </SelectContent>
      </Select>
      <div className="grid grid-cols-2 gap-2 text-[11px]">
        <label className="space-y-1" htmlFor="file-search-date-from"><span className="text-muted-foreground">From</span>
          <Input id="file-search-date-from" type="date" className="h-7 w-full px-1 text-[11px] md:text-[11px]" value={range.from} max={range.to || undefined} disabled={disabled} onChange={(event) => onChange({ from: event.target.value })} />
        </label>
        <label className="space-y-1" htmlFor="file-search-date-to"><span className="text-muted-foreground">To</span>
          <Input id="file-search-date-to" type="date" className="h-7 w-full px-1 text-[11px] md:text-[11px]" value={range.to} min={range.from || undefined} disabled={disabled} onChange={(event) => onChange({ to: event.target.value })} />
        </label>
      </div>
      <div>
        <Slider.Root className="relative flex h-5 w-full touch-none select-none items-center" min={timeline.min} max={timeline.max} step={1} value={timeline.value} disabled={disabled}
          onValueChange={(value) => onChange(timelineDateRange(value, timeline))}>
          <Slider.Track className="relative h-1 w-full grow rounded-full bg-muted"><Slider.Range className={`absolute h-full rounded-full ${active ? "bg-primary" : "bg-muted-foreground/30"}`} /></Slider.Track>
          <Slider.Thumb className="block size-3 rounded-full border border-primary bg-background shadow-xs focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50" aria-label="Range start date" aria-valuetext={range.from || "Any start date"} />
          <Slider.Thumb className="block size-3 rounded-full border border-primary bg-background shadow-xs focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50" aria-label="Range end date" aria-valuetext={range.to || "Any end date"} />
        </Slider.Root>
        <div className="flex justify-between text-[10px] text-muted-foreground"><span>{timelineDayDate(timeline.min)}</span><span>{timelineDayDate(timeline.max)}</span></div>
      </div>
      <div className="flex flex-wrap items-center gap-1" aria-label="Quick date ranges">
        {[7, 30, 90, 365].map((days) => <Button key={days} size="xs" variant="ghost" disabled={disabled} onClick={() => onChange({ from: addDays(today, 1 - days), to: today })}>{days === 365 ? "1y" : `${days}d`}</Button>)}
        <Button size="xs" variant={active ? "outline" : "secondary"} disabled={disabled} onClick={() => onChange({ from: "", to: "" })}>All time</Button>
      </div>
      {error && <p className="text-xs text-destructive" role="alert">{error}</p>}
    </div>
  );
}

export function FileSearchView({ search, onNotice }) {
  const {
    query, results, loading, error, searched, truncated, supported, onQueryChange,
    scannedCount, skippedCount, cancelled, onStopSearch, onRetrySearch, onRemoveItem, onRenameItem,
    directory, directoryLoading, directoryError, navigate: navigateDirectory, recursive, onRecursiveChange,
    exclusions, onSaveExclusions,
    dateRange, dateError, onDateRangeChange,
    fileTypes, onFileTypesChange, showHidden, onShowHiddenChange, sortOrder, onSortOrderChange,
  } = search;
  const [quickLookShortcut, setQuickLookShortcut] = useState(readQuickLookShortcut);
  const quickLookShortcutRef = useRef(quickLookShortcut);
  quickLookShortcutRef.current = quickLookShortcut;
  useEffect(() => {
    const refresh = () => setQuickLookShortcut(readQuickLookShortcut());
    window.addEventListener(QUICK_LOOK_SHORTCUT_CHANGED_EVENT, refresh);
    window.addEventListener("storage", refresh);
    return () => { window.removeEventListener(QUICK_LOOK_SHORTCUT_CHANGED_EVENT, refresh); window.removeEventListener("storage", refresh); };
  }, []);
  const [renaming, setRenaming] = useState(null);
  const renameInput = useRef(null);
  const renameSaving = useRef(false);
  const renameSession = useRef(0);
  useLayoutEffect(() => {
    if (!renaming) return;
    renameInput.current?.focus({ preventScroll: true });
    renameInput.current?.setSelectionRange(0, fileSearchRenameSelectionEnd(renaming.entry.name));
  }, [renaming?.session]);
  const [selectedPath, setSelectedPath] = useState(null);
  const [selectedPaths, setSelectedPaths] = useState(() => new Set());
  const selectedPathsRef = useRef(selectedPaths);
  selectedPathsRef.current = selectedPaths;
  const selectionAnchor = useRef(null);
  const selectionDismissed = useRef(false);
  useEffect(() => {
    function clearOutsideSelection(event) {
      if (event.button !== 0 || event.target.closest?.('[data-file-result], [data-slot="file-search-context-menu"]')) return;
      if (!selectedPathsRef.current.size) return;
      selectionDismissed.current = true;
      selectionAnchor.current = null;
      resultsHadFocus.current = false;
      const empty = new Set();
      selectedPathsRef.current = empty;
      setSelectedPaths(empty);
    }
    document.addEventListener("pointerdown", clearOutsideSelection, true);
    return () => document.removeEventListener("pointerdown", clearOutsideSelection, true);
  }, []);
  const [bulkBusy, setBulkBusy] = useState(false);
  const selectionIndex = useRef(0);
  const resultsList = useRef(null);
  const resultsHadFocus = useRef(false);
  const previewOpen = useRef(false);
  const previewBusy = useRef(false);
  const previewSnapshot = useRef("");
  const previewQueue = useRef(Promise.resolve());
  const queuePreview = useCallback((command, args) => {
    const request = previewQueue.current.catch(() => {}).then(() => invoke(command, args));
    previewQueue.current = request;
    return request;
  }, []);
  const pendingTrash = useRef(new Set());
  const [focusedPath, setFocusedPath] = useState(null);
  const [menuPath, setMenuPath] = useState(null);
  const [dragPath, setDragPath] = useState(null);
  const fileDragProps = useFileSearchDrag(supported, onNotice, {
    getPaths: entry => selectedPathsRef.current.has(entry.path)
      ? navigable.filter(item => selectedPathsRef.current.has(item.path)).map(item => item.path)
      : [entry.path],
    onStart: path => { setDragPath(path); select(path, false, { preserve: selectedPathsRef.current.has(path) }); },
    onEnd: () => setDragPath(null),
  });
  const [exclusionsInput, setExclusionsInput] = useState(exclusions.join("\n"));
  const [settingsError, setSettingsError] = useState("");
  const [directoriesOpen, setDirectoriesOpen] = useState(true);
  const [collapsedDirectories, setCollapsedDirectories] = useState(() => new Set());
  const scrollArea = useRef(null);
  const searchToolbar = useRef(null);
  const breadcrumbToolbar = useRef(null);
  const searchInput = useRef(null);
  const pendingDirectoryScroll = useRef(null);
  useLayoutEffect(() => {
    const anchor = pendingDirectoryScroll.current;
    pendingDirectoryScroll.current = null;
    const scroller = scrollArea.current;
    if (!anchor || !scroller || !anchor.group.isConnected) return;
    // Use the group's natural top: its sticky header can still appear at the
    // toolbar while the scroll position is far down inside that group.
    const delta = anchor.group.getBoundingClientRect().top - scroller.getBoundingClientRect().top - anchor.offset;
    scroller.scrollTo({ top: scroller.scrollTop + delta, behavior: "instant" });
  }, [collapsedDirectories]);

  function toggleDirectory(directory, event) {
    const header = event.currentTarget.parentElement;
    const scroller = scrollArea.current;
    if (header && scroller) pendingDirectoryScroll.current = {
      group: header.parentElement,
      offset: header.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
    };
    setCollapsedDirectories(previous => {
      const next = new Set(previous);
      if (next.has(directory)) next.delete(directory);
      else next.add(directory);
      return next;
    });
  }
  useEffect(() => {
    const toolbar = searchToolbar.current;
    const updateHeight = () => {
      const breadcrumbHeight = breadcrumbToolbar.current?.offsetHeight || 0;
      scrollArea.current?.style.setProperty("--file-search-breadcrumb-height", `${breadcrumbHeight}px`);
      scrollArea.current?.style.setProperty("--file-search-toolbar-height", `${toolbar.offsetHeight + breadcrumbHeight}px`);
    };
    updateHeight();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(updateHeight);
    observer.observe(toolbar);
    if (breadcrumbToolbar.current) observer.observe(breadcrumbToolbar.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (directory && !directoryLoading) searchInput.current?.focus({ preventScroll: true });
  }, [directory?.path, directoryLoading]);
  const visibleEntries = useMemo(() => directory?.entries.filter((entry) => showHidden || (!entry.isHidden && !entry.name.startsWith("."))) || [], [directory?.entries, showHidden]);
  const folders = useMemo(() => visibleEntries.filter((entry) => entry.isDirectory), [visibleEntries]);
  const hasSearch = Boolean(normalizeFileSearchQuery(query).trim() || dateRange.from || dateRange.to || fileTypes.length > 0);
  const files = useMemo(() => sortFileSearchEntries(hasSearch ? results : visibleEntries.filter((entry) => !entry.isDirectory), sortOrder), [hasSearch, results, visibleEntries, sortOrder]);

  const groups = useMemo(() => groupFileSearchEntries(files), [files]);
  const navigable = useMemo(() => groups.flatMap(group => collapsedDirectories.has(group.directory) ? [] : group.entries), [groups, collapsedDirectories]);
  const pinnedRows = useMemo(() => [focusedPath, menuPath, dragPath, renaming?.entry.path], [focusedPath, menuPath, dragPath, renaming?.entry.path]);
  const virtual = useFileSearchVirtual({ groups, collapsed: collapsedDirectories, scrollArea, resultsList, pinned: pinnedRows, scope: directory?.path });
  const visiblePaths = useMemo(() => navigable.map(entry => entry.path).join("\0"), [navigable]);
  const canPreviewSelection = useMemo(() => navigable.some(entry => selectedPaths.has(entry.path) && !entry.isDirectory), [navigable, selectedPaths]);
  const previewPaths = useMemo(() => navigable.filter(entry => !entry.isDirectory && (selectedPaths.size < 2 || selectedPaths.has(entry.path))).map(entry => entry.path), [navigable, selectedPaths]);
  const previewPathsKey = useMemo(() => previewPaths.join("\0"), [previewPaths]);
  const selectedPathsKey = useMemo(() => [...selectedPaths].join("\0"), [selectedPaths]);
  const previewPathsRef = useRef([]);
  previewPathsRef.current = previewPaths;
  const selectedRef = useRef(null);
  selectedRef.current = selectedPath;

  function select(path, focus = false, { extend = false, toggle = false, preserve = false } = {}) {
    if (!preserve) {
      const previous = selectedPathsRef.current;
      let next;
      if (extend) {
        const anchor = selectionAnchor.current || (previous.has(selectedRef.current) ? selectedRef.current : path);
        selectionAnchor.current = anchor;
        const range = fileSearchSelectionRange(navigable, anchor, path);
        next = new Set(toggle ? [...previous, ...range] : range);
      } else if (toggle) {
        next = new Set(previous);
        if (next.has(path)) next.delete(path);
        else next.add(path);
        selectionAnchor.current = path;
      } else {
        next = new Set([path]);
        selectionAnchor.current = path;
      }
      selectionDismissed.current = next.size === 0;
      selectedPathsRef.current = next;
      setSelectedPaths(next);
    }
    selectedRef.current = path;
    setSelectedPath(path);
    virtual.reveal(path, focus);
  }

  useEffect(() => {
    const remainingSelection = navigable.filter(entry => selectedPathsRef.current.has(entry.path));
    const next = navigable.some(entry => entry.path === selectedPath) ? selectedPath
      : fileSearchSelection(remainingSelection, selectedPath, selectionIndex.current)
        || fileSearchSelection(navigable, selectedPath, selectionIndex.current);
    setSelectedPaths(previous => {
      const visible = new Set(navigable.map(entry => entry.path));
      const retained = new Set([...previous].filter(path => visible.has(path)));
      if (!selectionDismissed.current && !retained.size && next && (previous.size || next !== selectedPath)) retained.add(next);
      if (retained.size === previous.size && [...retained].every(path => previous.has(path))) return previous;
      selectedPathsRef.current = retained;
      return retained;
    });
    const hadResultFocus = resultsList.current?.contains(document.activeElement) || document.activeElement === document.body;
    if (next !== selectedPath) {
      setSelectedPath(next);
      if (hadResultFocus && selectedPath && !document.activeElement?.closest('[data-slot="file-search-directory-divider"]')) {
        if (next) virtual.reveal(next, true);
        else resultsList.current?.focus({ preventScroll: true });
      }
    } else if (next && resultsHadFocus.current && document.activeElement === document.body) {
      virtual.reveal(next, true);
    }
    if (!selectionDismissed.current && !navigable.some(entry => entry.path === selectionAnchor.current)) selectionAnchor.current = next;
    selectionIndex.current = Math.max(0, navigable.findIndex(entry => entry.path === next));
  }, [visiblePaths, selectedPath]);

  useEffect(() => {
    if (!supported) return;
    let disposed = false;
    const cleanups = [];
    for (const name of ["file-preview-selection", "file-preview-closed"]) {
      listen(name, ({ payload }) => {
        if (disposed) return;
        if (name === "file-preview-selection") {
          if (selectionDismissed.current || !previewOpen.current) return;
          selectedRef.current = payload;
          previewSnapshot.current = JSON.stringify([previewPathsRef.current, payload, quickLookShortcutRef.current]);
          select(payload, false, { preserve: selectedPathsRef.current.size > 1 });
        }
        else {
          previewOpen.current = false;
          if (!selectionDismissed.current) virtual.reveal(selectedRef.current, true);
        }
      }).then(cleanup => disposed ? cleanup() : cleanups.push(cleanup)).catch(() => {});
    }
    return () => {
      disposed = true;
      cleanups.forEach(cleanup => cleanup());
      previewOpen.current = false;
      void queuePreview("close_search_preview", { release: true }).catch(() => {});
    };
  }, [supported]);

  useEffect(() => {
    if (!previewOpen.current) return;
    if (!previewPaths.length || !selectedPaths.size) {
      previewOpen.current = false;
      void queuePreview("close_search_preview").catch(() => {});
    } else {
      const path = selectedPaths.has(selectedPath) && previewPaths.includes(selectedPath)
        ? selectedPath : previewPaths.find(path => selectedPaths.has(path)) || previewPaths[0];
      const snapshot = JSON.stringify([previewPaths, path, quickLookShortcut]);
      if (previewSnapshot.current === snapshot) return;
      previewSnapshot.current = snapshot;
      void queuePreview("preview_search_file", { path, paths: previewPaths, updateOnly: true, shortcut: quickLookShortcutBinding(quickLookShortcut) }).catch(() => {});
    }
  }, [previewPathsKey, selectedPathsKey, selectedPath, quickLookShortcut]);

  function onResultsKeyDown(event) {
    if (event.defaultPrevented || event.isComposing || renaming) return;
    if (event.target.closest("input, textarea, select, [contenteditable=true]")) return;
    const isRow = event.target.hasAttribute("data-file-result");
    if (!isRow && event.target !== resultsList.current) return;
    const entry = navigable.find(entry => entry.path === selectedPath && selectedPaths.has(entry.path)) || navigable.find(entry => selectedPaths.has(entry.path));
    if (matchesQuickLookShortcut(event, quickLookShortcut)) {
      event.preventDefault(); event.stopPropagation();
      if (entry && !entry.isDirectory) void act("preview", entry.path);
      return;
    }
    if (event.altKey) return;
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "o") {
      event.preventDefault();
      if (entry) entry.isDirectory ? navigate(entry.path) : void act("open", entry.path);
      return;
    }
    if (isFileSearchRenameShortcut(event)) {
      event.preventDefault();
      if (entry?.isDirectory) navigate(entry.path);
      else if (entry) startRename(entry);
      return;
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
      event.preventDefault();
      const next = new Set(navigable.map(entry => entry.path));
      selectionDismissed.current = false;
      selectedPathsRef.current = next;
      setSelectedPaths(next);
      selectionAnchor.current = selectedPath || navigable[0]?.path || null;
      return;
    }
    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && event.key.toLowerCase() === "c") {
      event.preventDefault();
      void actOnSelection("copy-item");
      return;
    }
    if (event.metaKey || event.ctrlKey) return;
    if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const currentIndex = navigable.findIndex(entry => entry.path === selectedPath);
      if (event.key === "ArrowUp" && currentIndex === 0 && !event.shiftKey) {
        searchInput.current?.focus({ preventScroll: true });
        return;
      }
      const index = fileSearchNavigationIndex(event.key, currentIndex, navigable.length);
      if (index >= 0) select(navigable[index].path, true, { extend: event.shiftKey });
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (previewOpen.current) {
        previewOpen.current = false;
        void queuePreview("close_search_preview").catch(() => {});
      } else searchInput.current?.focus({ preventScroll: true });
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (event.repeat) return;
      const entry = navigable.find(entry => entry.path === selectedPath && selectedPaths.has(entry.path))
        || navigable.find(entry => selectedPaths.has(entry.path));
      if (!entry) return;
      entry.isDirectory ? navigate(entry.path) : void act("open", entry.path);
    }
  }

  function toggleDirectories() {
    if (directoriesOpen && scrollArea.current?.scrollTop === 0) setDirectoriesOpen(false);
    else {
      setDirectoriesOpen(true);
      scrollArea.current?.scrollTo({ top: 0, behavior: "instant" });
    }
  }

  function navigate(path) {
    setRenaming(null);
    selectionDismissed.current = false;
    setSelectedPath(null);
    setSelectedPaths(new Set());
    selectedPathsRef.current = new Set();
    selectionAnchor.current = null;
    selectionIndex.current = 0;
    if (previewOpen.current) {
      previewOpen.current = false;
      void queuePreview("close_search_preview").catch(() => {});
    }
    setDirectoriesOpen(true);
    scrollArea.current?.scrollTo({ top: 0, behavior: "instant" });
    return navigateDirectory(path);
  }

  function startRename(entry) {
    if (!supported || entry.isDirectory || renameSaving.current) return;
    if (selectedPathsRef.current.size > 1) { onNotice("Select one file to rename."); return; }
    select(entry.path, true);
    setRenaming({ entry, value: entry.name, error: "", busy: false, session: ++renameSession.current });
  }

  function cancelRename() {
    if (renameSaving.current) return;
    const path = renaming?.entry.path;
    setRenaming(null);
    virtual.reveal(path, true);
  }

  async function submitRename() {
    if (!renaming || renameSaving.current) return;
    try {
      const name = validateFileSearchRename(renaming.value);
      if (name === renaming.entry.name) { cancelRename(); return; }
      renameSaving.current = true;
      setRenaming(current => ({ ...current, busy: true, error: "" }));
      const path = await invoke("rename_search_item", { path: renaming.entry.path, name });
      const entry = { ...renaming.entry, path, name, isHidden: name.startsWith(".") || (renaming.entry.isHidden && !renaming.entry.name.startsWith(".")) };
      onRenameItem(renaming.entry.path, entry);
      setRenaming(null);
      select(path);
      virtual.reveal(path, true);
      onNotice("File renamed.");
    } catch (error) {
      setRenaming(current => current ? { ...current, busy: false, error: error?.message || String(error) } : null);
      requestAnimationFrame(() => renameInput.current?.focus({ preventScroll: true }));
    } finally { renameSaving.current = false; }
  }

  async function act(action, path) {
    if (action === "trash" && pendingTrash.current.has(path)) return;
    if (action === "trash") pendingTrash.current.add(path);
    try {
      if (action === "rename") {
        const entry = navigable.find(entry => entry.path === path);
        if (entry) startRename(entry);
      } else if (action === "copy-item") {
        await invoke("copy_search_item", { path });
        onNotice("Item copied. Paste it in Finder to copy the file or directory.");
      } else if (action === "trash") {
        await invoke("trash_search_item", { path });
        onRemoveItem(path);
        onNotice("Moved to Trash.");
      } else if (action === "open") await invoke("open_search_file", { path });
      else if (action === "preview") {
        if (previewBusy.current) return;
        previewBusy.current = true;
        select(path, false, { preserve: selectedPathsRef.current.has(path) });
        if (previewOpen.current && selectedPath === path) {
          await queuePreview("close_search_preview");
          previewOpen.current = false;
        } else {
          previewOpen.current = true;
          const paths = selectedPathsRef.current.size > 1
            ? previewPathsRef.current.filter(path => selectedPathsRef.current.has(path))
            : navigable.filter(entry => !entry.isDirectory).map(entry => entry.path);
          previewSnapshot.current = JSON.stringify([paths, path, quickLookShortcut]);
          await queuePreview("preview_search_file", { path, paths, shortcut: quickLookShortcutBinding(quickLookShortcut) });
        }
      }
      else if (action === "reveal") await revealItemInDir(path);
      else {
        await invoke("plugin:clipboard-manager|write_text", { text: path });
        onNotice("File path copied.");
      }
    } catch (error) {
      if (action === "preview") previewOpen.current = false;
      onNotice(`Could not ${action === "trash" ? "move to Trash" : action === "copy-item" ? "copy item" : action === "copy" ? "copy path" : action === "reveal" ? "show in Finder" : action === "preview" ? "preview file" : "open file"}: ${error?.message || String(error)}. Check that the item still exists and you have permission to access it.`);
    } finally {
      if (action === "preview") previewBusy.current = false;
      pendingTrash.current.delete(path);
    }
  }

  async function actOnSelection(action) {
    const paths = navigable.filter(entry => selectedPathsRef.current.has(entry.path)).map(entry => entry.path);
    if (!paths.length || bulkBusy) return;
    if (action === "preview") {
      const entry = navigable.find(entry => selectedPathsRef.current.has(entry.path) && !entry.isDirectory);
      if (entry) await act("preview", entry.path);
      return;
    }
    setBulkBusy(true);
    try {
      if (action === "copy-item") {
        await invoke("copy_search_item", { paths });
        onNotice(`${paths.length} items copied. Paste in Finder to copy the files or directories.`);
      } else if (action === "copy") {
        await invoke("plugin:clipboard-manager|write_text", { text: paths.join("\n") });
        onNotice(`${paths.length} file paths copied.`);
      } else {
        // Trashing a selected directory also removes its selected descendants.
        const targets = paths.filter(path => !paths.some(parent => parent !== path && path.startsWith(`${parent}/`)));
        const outcomes = await Promise.allSettled(targets.map(async path => {
          if (pendingTrash.current.has(path)) throw new Error("This item is already being moved to Trash.");
          pendingTrash.current.add(path);
          try {
            await invoke("trash_search_item", { path });
            onRemoveItem(path);
          } finally { pendingTrash.current.delete(path); }
        }));
        const failed = outcomes.filter(outcome => outcome.status === "rejected");
        const moved = targets.length - failed.length;
        onNotice(failed.length
          ? `${moved} moved to Trash; ${failed.length} could not be moved: ${failed[0].reason?.message || String(failed[0].reason)}`
          : `${moved} items moved to Trash.`);
      }
    } catch (error) { onNotice(`Could not ${action === "copy-item" ? "copy items" : "copy file paths"}: ${error?.message || String(error)}`); }
    finally { setBulkBusy(false); }
  }

  function saveExclusions(event) {
    event.preventDefault();
    try {
      onSaveExclusions(exclusionsInput);
      setSettingsError("");
      onNotice("File search exclusions saved.");
    } catch (error) {
      setSettingsError(error?.message || String(error));
    }
  }

  return (
    <div ref={scrollArea} className="min-h-0 flex-1 overflow-y-auto" aria-label="File search workspace">
      <div className="flex min-h-full flex-col">
      {directoriesOpen && <div className="flex shrink-0 flex-wrap items-center gap-1.5 bg-card px-6 pb-2 pt-4 text-card-foreground">
          <h2 className="mr-2 text-xs font-medium text-muted-foreground">Directories <span className="font-normal">({folders.length})</span></h2>
          <DirectoryFavoritesBar home={directory?.home} currentPath={directory?.path} supported={supported} disabled={directoryLoading} onNavigate={navigate} onNotice={onNotice} />
      </div>}
      <div ref={breadcrumbToolbar} data-slot="file-search-breadcrumb-toolbar" className="sticky top-0 z-20 flex min-w-0 shrink-0 items-center gap-2 border-b bg-background px-6 py-2">
        <Button size="xs" variant="outline" aria-controls="file-search-directories" aria-expanded={directoriesOpen} onClick={toggleDirectories}>
          <Folder />{directoriesOpen ? "Directories" : "Open directories"}{directoriesOpen ? <ChevronUp /> : <ChevronDown />}
        </Button>
        <Button size="xs" variant="outline" disabled={!directory?.parent || directoryLoading} onClick={() => navigate(directory.parent)}><ArrowLeft />Up</Button>
        <DirectoryBreadcrumb path={directory?.path} disabled={!supported || directoryLoading} onNavigate={navigate} />
      </div>
      {directoriesOpen && <section id="file-search-directories" className="shrink-0 space-y-2 bg-card px-6 pb-3 pt-2 text-card-foreground" aria-label="Directory navigation" aria-busy={directoryLoading}>
        {directoryError && <p className="text-xs text-destructive" role="alert">{directoryError}</p>}
        {directoryLoading ? <p className="text-xs text-muted-foreground" role="status">Loading directory…</p> : (
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-x-2 gap-y-0.5" aria-label="Subdirectories">
            {folders.map((folder) => <FileSearchContextMenu key={folder.path} entry={folder} supported={supported} onAction={act}><li className="min-w-0">
              <Button size="xs" variant="ghost" className="w-full justify-start px-1.5 font-normal" title={folder.path} draggable onDragStart={(event) => { event.dataTransfer.setData(DIRECTORY_DRAG_TYPE, folder.path); event.dataTransfer.effectAllowed = "copy"; }} onClick={() => navigate(folder.path)}><FileSearchFileIcon entry={folder} compact /><span className="truncate">{folder.name}</span></Button>
            </li></FileSearchContextMenu>)}
          </ul>
        )}
        {directory && !directoryLoading && !folders.length && <p className="text-xs text-muted-foreground">No subdirectories.</p>}
      </section>}

      <section className="flex flex-1 flex-col" aria-label="File search">
        <div ref={searchToolbar} className="sticky top-[var(--file-search-breadcrumb-height)] z-10 shrink-0 space-y-2 border-y bg-background px-6 py-2 shadow-xs">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-48 flex-1">
              <label className="sr-only" htmlFor="file-search">Search files and folders by name</label>
              <Search className="pointer-events-none absolute left-2.5 top-2 size-4 text-muted-foreground" aria-hidden="true" />
              <Input ref={searchInput} id="file-search" className="h-8 pl-8" autoFocus value={query} disabled={!supported || !directory || directoryLoading}
                onKeyDown={event => {
                  if (event.key === "ArrowDown" && !event.altKey && !event.metaKey && !event.ctrlKey && navigable.length) {
                    event.preventDefault();
                    select(navigable[0].path, true);
                  }
                }} placeholder="Search by name or pattern, e.g. *.png…" onChange={(event) => onQueryChange(event.target.value)} />
            </div>
            <Button size="xs" variant={showHidden ? "secondary" : "outline"} aria-pressed={showHidden} disabled={!supported || directoryLoading} onClick={() => onShowHiddenChange(!showHidden)}>
              {showHidden ? <Eye /> : <EyeOff />}Show hidden
            </Button>
            <label className="flex items-center gap-1.5 text-xs" htmlFor="file-search-recursive">
              <Checkbox id="file-search-recursive" checked={recursive} disabled={!supported || directoryLoading} onCheckedChange={(checked) => onRecursiveChange(checked === true)} />Include subdirectories
            </label>
          </div>
        </div>

        <div className="relative grid flex-1 items-start md:grid-cols-[minmax(0,1fr)_19rem]">
          <div aria-hidden="true" data-slot="search-filter-divider" className="pointer-events-none absolute inset-y-0 right-[19rem] hidden border-l md:block" />
          <div className="min-w-0 self-stretch bg-card px-6 pb-6 text-card-foreground">
            <div className="my-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
              <p role="status" aria-live="polite">
              {!supported ? FILE_SEARCH_REQUIRED_MESSAGE : directoryLoading ? "Loading directory…" : loading ? `Searching… ${results.length} ${results.length === 1 ? "match" : "matches"} · ${scannedCount || 0} items checked` : error || dateError ? null
                : cancelled ? `Search stopped. ${results.length} matches found so far.`
                : !hasSearch ? `${files.length} ${files.length === 1 ? "file" : "files"} in the current directory. Enter a filename or select a date range to search${recursive ? " subdirectories too" : " this directory"}.`
                : searched && !results.length ? "No matching files found. Check file type, dates, hidden items, or exclusions."
                : searched ? `${results.length} ${results.length === 1 ? "result" : "results"}${truncated ? " — showing the first 200 matches. Refine your search to see fewer results." : ""}` : null}
              </p>
              <label className="ml-auto flex shrink-0 items-center gap-2" htmlFor="file-search-sort">
                Sort by
                <Select value={sortOrder} disabled={!supported} onValueChange={onSortOrderChange}>
                  <SelectTrigger id="file-search-sort" size="sm" className="data-[size=sm]:h-7 px-2 py-1 text-xs text-foreground"><SelectValue /></SelectTrigger>
                  <SelectContent position="popper" align="end">
                    {FILE_SEARCH_SORT_OPTIONS.map(option => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </label>
              {loading && <Button size="xs" variant="outline" onClick={onStopSearch}>Stop</Button>}
              {cancelled && <Button size="xs" variant="outline" onClick={onRetrySearch}>Search again</Button>}
            </div>
            {skippedCount > 0 && <p className="mb-2 text-xs text-muted-foreground">{skippedCount} inaccessible items skipped.</p>}
            {error && <p className="mb-3 text-sm text-destructive" role="alert">{error}</p>}
            <ul ref={resultsList} style={{ overflowAnchor: "none" }} tabIndex={-1} aria-label="File search results" aria-busy={loading || directoryLoading} onKeyDown={onResultsKeyDown}
              onFocusCapture={event => { resultsHadFocus.current = true; setFocusedPath(event.target.closest('[data-file-result]')?.dataset.filePath || null); }}
              onBlurCapture={event => {
                if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) { resultsHadFocus.current = false; setFocusedPath(null); }
              }}>
              <li className="sr-only">Arrow keys select. Hold Shift to select a range. Command or Control click toggles individual files. Enter renames on macOS; F2 renames on other platforms. Double-click or Command/Control-O opens. {formatShortcut(quickLookShortcut)} toggles Quick Look.</li>
              {!directoryLoading && groups.map((group, index) => {
                const collapsed = collapsedDirectories.has(group.directory);
                const groupId = `file-search-group-${encodeURIComponent(group.entries[0].path)}`;
                return (
                  <li key={`${group.directory}:${index}`}>
                    <div ref={virtual.refForKey(virtual.layout.sections[index].headerKey)} data-slot="file-search-directory-divider" className="sticky top-[var(--file-search-toolbar-height)] z-5 -mx-2 flex min-w-0 items-center gap-2 bg-card px-2 pb-1 pt-4 text-[11px] text-muted-foreground">
                      <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded py-1 text-left hover:text-foreground focus-visible:outline-ring" title={group.directory} aria-label={`Files in ${group.directory}`} aria-expanded={!collapsed} aria-controls={groupId} onClick={event => toggleDirectory(group.directory, event)}>
                        {collapsed ? <ChevronRight className="size-3 shrink-0" aria-hidden="true" /> : <ChevronDown className="size-3 shrink-0" aria-hidden="true" />}
                        <span className="truncate">{group.directory}</span>
                        <span className="shrink-0">({group.entries.length})</span>
                        <span className="min-w-4 flex-1 border-t" aria-hidden="true" />
                      </button>
                      <Button data-result-action="" variant="ghost" size="icon-xs" title="Browse directory" aria-label={`Browse directory ${group.directory}`} onClick={() => navigate(group.directory)}><FolderOpen /></Button>
                    </div>
                    <ul id={groupId} aria-label={`Files in ${group.directory}`} hidden={collapsed}>
                    {!collapsed && virtual.segments[index].map(segment => {
                      if (!segment.entry) return <li key={segment.key} aria-hidden="true" data-slot="file-search-spacer" style={{ height: segment.height }} />;
                      const { entry: result, rowIndex } = segment;
                      const type = fileSearchTypeForEntry(result);
                      const isSelected = selectedPaths.has(result.path) && renaming?.entry.path !== result.path;
                      return <FileSearchContextMenu key={result.path} entry={result} supported={supported} onAction={act}
                        onOpenChange={open => {
                          setMenuPath(open ? result.path : null);
                          if (!open) virtual.reveal(result.path, true, false);
                        }}
                        selectionCount={selectedPaths.has(result.path) ? selectedPaths.size : 1}
                        onSelectionAction={actOnSelection} selectionBusy={bulkBusy}
                        canPreviewSelection={canPreviewSelection}><li {...fileDragProps(result)} ref={virtual.refForKey(segment.key)}
                        data-file-result="" data-file-path={result.path} aria-setsize={group.entries.length} aria-posinset={rowIndex + 1} style={{ scrollMarginTop: "calc(var(--file-search-toolbar-height) + 3rem + 8px)" }} tabIndex={selectedPath === result.path ? 0 : -1}
                        aria-current={selectedPath === result.path ? "true" : undefined}
                        data-selected={isSelected ? "true" : "false"}
                        onContextMenuCapture={() => select(result.path, false, { preserve: selectedPathsRef.current.has(result.path) })}
                        aria-label={`${result.name}${isSelected ? ", selected" : ""}`}
                        onFocus={event => { if (event.target === event.currentTarget) setSelectedPath(result.path); }}
                        onMouseDown={event => { if (event.shiftKey && !event.target.closest("[data-result-action]")) event.preventDefault(); }}
                        onClick={event => { if (!event.target.closest("[data-result-action]")) select(result.path, true, { extend: event.shiftKey, toggle: event.metaKey || event.ctrlKey }); }}
                        onDoubleClick={event => { if (!event.target.closest("[data-result-action]")) result.isDirectory ? navigate(result.path) : void act("open", result.path); }}
                        className={`-mx-2 flex select-none items-center gap-3 border-b px-2 py-3 ${isSelected ? `rounded text-blue-950 outline-none dark:text-blue-50 ${rowIndex % 2 ? "bg-blue-500/20 dark:bg-blue-500/25" : "bg-blue-500/15 dark:bg-blue-500/20"}` : `outline-none hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-blue-500 focus-visible:-outline-offset-2 focus-visible:outline-dashed dark:focus-visible:outline-blue-400 ${rowIndex % 2 ? "bg-muted/25" : ""}`}`}>
                    <button type="button" className={`flex size-8 shrink-0 items-center justify-center rounded focus-visible:outline-ring ${supported ? "cursor-grab select-none active:cursor-grabbing" : ""}`} tabIndex={-1} aria-label={`Select ${result.name}`} title={supported ? "Drag selected items to another app, or double click to open" : undefined}>
                      {type?.icon === "image" ? <FileSearchImagePreview entry={result} /> : <FileSearchFileIcon entry={result} />}
                    </button>
                    <div className="min-w-0 flex-1">
                      {renaming?.entry.path === result.path ? <div data-result-action="" className="h-[18px]">
                        <Input ref={renameInput} aria-label={`Rename ${result.name}`} aria-invalid={Boolean(renaming.error)} aria-describedby={renaming.error ? "file-rename-error" : undefined} className="block h-full rounded-sm px-1 py-0 text-sm leading-tight" value={renaming.value} disabled={renaming.busy}
                          onChange={event => setRenaming(current => ({ ...current, value: event.target.value, error: "" }))}
                          onBlur={() => { if (!renameSaving.current) setRenaming(null); }}
                          onKeyDown={event => {
                            if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); event.stopPropagation(); void submitRename(); }
                            else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancelRename(); }
                          }} />
                      </div> : <button type="button" tabIndex={-1} className={`block h-[18px] max-w-full truncate text-left text-sm leading-[18px] font-medium hover:underline focus-visible:outline-ring ${supported ? "cursor-grab select-none active:cursor-grabbing" : ""}`} title={result.path}>{result.name}</button>}
                      <div className={`mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] leading-tight ${isSelected ? "text-blue-800/80 dark:text-blue-200/80" : "text-muted-foreground"}`}>
                        <span>Created: <time dateTime={result.createdAt == null ? undefined : new Date(result.createdAt).toISOString()}>{formatFileSearchTimestamp(result.createdAt)}</time></span>
                        <span>Modified: <time dateTime={result.modifiedAt == null ? undefined : new Date(result.modifiedAt).toISOString()}>{formatFileSearchTimestamp(result.modifiedAt)}</time></span>
                      </div>
                      {renaming?.entry.path === result.path && renaming.error && <p id="file-rename-error" className="mt-1 text-xs text-destructive" role="alert">{renaming.error}</p>}
                    </div>
                    <Button data-result-action="" variant="outline" size="xs" onClick={() => result.isDirectory ? navigate(result.path) : act("open", result.path)} aria-label={`Open ${result.name}`}>Open</Button>
                    {supported && !result.isDirectory && <Button data-result-action="" variant="ghost" size="icon-xs" title="Quick Look" aria-label={`Quick Look: ${result.name}`} onClick={() => act("preview", result.path)}><Eye /></Button>}
                    <Button data-result-action="" variant="ghost" size="icon-xs" title="Reveal in Finder" aria-label={`Reveal ${result.name} in Finder`} onClick={() => act("reveal", result.path)}><FolderOpen /></Button>
                    <Button data-result-action="" variant="ghost" size="icon-xs" title="Copy full path" aria-label={`Copy path for ${result.name}`} onClick={() => act("copy", result.path)}><Copy /></Button>
                      </li></FileSearchContextMenu>;
                    })}
                    </ul>
                  </li>
                );
              })}
            </ul>
          </div>
          <aside aria-label="Search filters" className="order-first space-y-5 border-b p-4 md:sticky md:top-[var(--file-search-toolbar-height)] md:order-last md:max-h-[calc(100dvh-var(--file-search-toolbar-height)-4rem)] md:overflow-y-auto md:border-b-0">
            <h2 className="text-sm font-semibold">Filters</h2>
            <FileTypeFilters value={fileTypes} onChange={onFileTypesChange} disabled={!supported || !directory || directoryLoading} onNotice={onNotice} />
            <section className="space-y-2 border-t pt-3" aria-label="Date filters">
              <h3 className="text-xs font-medium">Dates</h3>
              <FileDateTimeline range={dateRange} onChange={onDateRangeChange} disabled={!supported || !directory || directoryLoading} error={dateError} />
            </section>
            <details className="border-t pt-3 text-xs text-muted-foreground">
              <summary className="cursor-pointer">Search exclusions ({exclusions.length})</summary>
              <form className="mt-2 space-y-2" onSubmit={saveExclusions}>
                <label htmlFor="file-search-exclusions">Excluded directories — one name or full path per line</label>
                <Textarea id="file-search-exclusions" rows={3} value={exclusionsInput} onChange={(event) => setExclusionsInput(event.target.value)} placeholder={"vendor\nnode_modules\n/Users/you/Archive"} />
                <p>Names exclude matching directories anywhere. Full paths exclude that directory and its contents. Directory navigation remains available.</p>
                {settingsError && <p className="text-destructive" role="alert">{settingsError}</p>}
                <div className="flex gap-2"><Button size="xs" type="submit">Save exclusions</Button><Button size="xs" type="button" variant="outline" onClick={() => setExclusionsInput(DEFAULT_FILE_SEARCH_EXCLUSIONS.join("\n"))}>Restore defaults</Button></div>
              </form>
            </details>
          </aside>
        </div>
      </section>
      </div>
    </div>
  );
}
