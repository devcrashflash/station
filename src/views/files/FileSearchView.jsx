import { fileSearchIcons } from "@/lib/fileSearchVisuals";
import { useCallback, useEffect, useRef, useState } from "react";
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
import { addDays, formatLocalDate } from "@/lib/activity";
import {
  createFileSearchController, DEFAULT_FILE_SEARCH_EXCLUSIONS,
  emptyFileSearch, FILE_SEARCH_REQUIRED_MESSAGE, normalizeFileSearchExclusions,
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
      await fileSearchIcons.prime(next.entries);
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
    onRefreshDirectory: () => navigate(config.current.directory),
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
    scannedCount, skippedCount, cancelled, onStopSearch, onRetrySearch, onRefreshDirectory,
    directory, directoryLoading, directoryError, navigate: navigateDirectory, recursive, onRecursiveChange,
    exclusions, onSaveExclusions,
    dateRange, dateError, onDateRangeChange,
    fileTypes, onFileTypesChange, showHidden, onShowHiddenChange, sortOrder, onSortOrderChange,
  } = search;
  const fileDragProps = useFileSearchDrag(supported, onNotice);
  const [exclusionsInput, setExclusionsInput] = useState(exclusions.join("\n"));
  const [settingsError, setSettingsError] = useState("");
  const [directoriesOpen, setDirectoriesOpen] = useState(true);
  const [collapsedDirectories, setCollapsedDirectories] = useState(() => new Set());
  const scrollArea = useRef(null);
  const searchToolbar = useRef(null);
  const breadcrumbToolbar = useRef(null);
  const searchInput = useRef(null);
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
  }, [directory, directoryLoading]);
  const visibleEntries = directory?.entries.filter((entry) => showHidden || (!entry.isHidden && !entry.name.startsWith("."))) || [];
  const folders = visibleEntries.filter((entry) => entry.isDirectory);
  const hasSearch = Boolean(query.trim() || dateRange.from || dateRange.to || fileTypes.length > 0);
  const files = sortFileSearchEntries(hasSearch ? results : visibleEntries.filter((entry) => !entry.isDirectory), sortOrder);

  function toggleDirectories() {
    if (directoriesOpen && scrollArea.current?.scrollTop === 0) setDirectoriesOpen(false);
    else {
      setDirectoriesOpen(true);
      scrollArea.current?.scrollTo({ top: 0, behavior: "instant" });
    }
  }

  function navigate(path) {
    setDirectoriesOpen(true);
    scrollArea.current?.scrollTo({ top: 0, behavior: "instant" });
    return navigateDirectory(path);
  }

  async function act(action, path) {
    try {
      if (action === "copy-item") {
        await invoke("copy_search_item", { path });
        onNotice("Item copied. Paste it in Finder to copy the file or directory.");
      } else if (action === "trash") {
        await invoke("trash_search_item", { path });
        await onRefreshDirectory?.();
        onNotice("Moved to Trash.");
      } else if (action === "open") await invoke("open_search_file", { path });
      else if (action === "preview") await invoke("preview_search_file", { path });
      else if (action === "reveal") await revealItemInDir(path);
      else {
        await invoke("plugin:clipboard-manager|write_text", { text: path });
        onNotice("File path copied.");
      }
    } catch (error) {
      onNotice(`Could not ${action === "trash" ? "move to Trash" : action === "copy-item" ? "copy item" : action === "copy" ? "copy path" : action === "reveal" ? "show in Finder" : action === "preview" ? "preview file" : "open file"}: ${error?.message || String(error)}. Check that the item still exists and you have permission to access it.`);
    }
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
                placeholder="Search by name or pattern, e.g. *.png…" onChange={(event) => onQueryChange(event.target.value)} />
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
            <ul aria-label="File search results" aria-busy={loading || directoryLoading}>
              {!directoryLoading && groupFileSearchEntries(files).map((group, index) => {
                const showDivider = hasSearch && (index > 0 || group.directory !== directory?.path);
                const collapsed = showDivider && collapsedDirectories.has(group.directory);
                const groupId = `file-search-group-${encodeURIComponent(group.entries[0].path)}`;
                return (
                  <li key={group.entries[0].path}>
                    {showDivider && <div data-slot="file-search-directory-divider" className="flex min-w-0 items-center gap-2 pb-1 pt-4 text-[11px] text-muted-foreground">
                      <button type="button" className="flex min-w-0 flex-1 items-center gap-2 rounded py-1 text-left hover:text-foreground focus-visible:outline-ring" title={group.directory} aria-label={`Files in ${group.directory}`} aria-expanded={!collapsed} aria-controls={groupId} onClick={() => setCollapsedDirectories(previous => {
                        const next = new Set(previous);
                        if (next.has(group.directory)) next.delete(group.directory);
                        else next.add(group.directory);
                        return next;
                      })}>
                        {collapsed ? <ChevronRight className="size-3 shrink-0" aria-hidden="true" /> : <ChevronDown className="size-3 shrink-0" aria-hidden="true" />}
                        <span className="truncate">{group.directory}</span>
                        <span className="shrink-0">({group.entries.length})</span>
                        <span className="min-w-4 flex-1 border-t" aria-hidden="true" />
                      </button>
                      <Button variant="ghost" size="icon-xs" title="Browse directory" aria-label={`Browse directory ${group.directory}`} onClick={() => navigate(group.directory)}><FolderOpen /></Button>
                    </div>}
                    <ul id={groupId} aria-label={`Files in ${group.directory}`} hidden={collapsed}>
                    {group.entries.map(result => {
                      const type = fileSearchTypeForEntry(result);
                      return <FileSearchContextMenu key={result.path} entry={result} supported={supported} onAction={act}><li className="flex items-center gap-3 border-b py-3">
                    <button type="button" {...fileDragProps(result)} className={`flex size-8 shrink-0 items-center justify-center rounded focus-visible:outline-ring ${supported && !result.isDirectory ? "cursor-grab select-none active:cursor-grabbing" : ""}`} aria-label={`Open ${result.isDirectory ? "folder" : "file"} ${result.name}`} title={supported && !result.isDirectory ? "Drag to another app, or click to open" : undefined} onClick={() => result.isDirectory ? navigate(result.path) : act("open", result.path)}>
                      {type?.icon === "image" ? <FileSearchImagePreview entry={result} /> : <FileSearchFileIcon entry={result} />}
                    </button>
                    <div className="min-w-0 flex-1">
                      <button type="button" {...fileDragProps(result)} className={`max-w-full truncate text-left text-sm font-medium hover:underline focus-visible:outline-ring ${supported && !result.isDirectory ? "cursor-grab select-none active:cursor-grabbing" : ""}`} onClick={() => result.isDirectory ? navigate(result.path) : act("open", result.path)} title={result.path}>{result.name}</button>
                      <p className="truncate text-xs text-muted-foreground" title={result.path}>{result.path}</p>
                      <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                        <span>Created: <time dateTime={result.createdAt == null ? undefined : new Date(result.createdAt).toISOString()}>{formatFileSearchTimestamp(result.createdAt)}</time></span>
                        <span>Modified: <time dateTime={result.modifiedAt == null ? undefined : new Date(result.modifiedAt).toISOString()}>{formatFileSearchTimestamp(result.modifiedAt)}</time></span>
                      </div>
                    </div>
                    <Button variant="outline" size="xs" onClick={() => act("open", result.path)} aria-label={`Open ${result.name}`}>Open</Button>
                    {supported && !result.isDirectory && <Button variant="ghost" size="icon-xs" title="Quick Look" aria-label={`Quick Look: ${result.name}`} onClick={() => act("preview", result.path)}><Eye /></Button>}
                    <Button variant="ghost" size="icon-xs" title="Reveal in Finder" aria-label={`Reveal ${result.name} in Finder`} onClick={() => act("reveal", result.path)}><FolderOpen /></Button>
                    <Button variant="ghost" size="icon-xs" title="Copy full path" aria-label={`Copy path for ${result.name}`} onClick={() => act("copy", result.path)}><Copy /></Button>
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
