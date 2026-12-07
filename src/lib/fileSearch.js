import fileTypes from "../features/file-search/fileTypes.json" with { type: "json" };
import { addDays, formatLocalDate, localDayBounds, parseLocalDate } from "./activity.js";

export const FILE_SEARCH_REQUIRED_MESSAGE = "File Search requires the macOS desktop app.";
export const DEFAULT_FILE_SEARCH_EXCLUSIONS = ["vendor", "node_modules"];
export const FILE_SEARCH_EXCLUSIONS_KEY = "dcf-file-search-exclusions-v1";
export const FILE_SEARCH_ENABLED_KEY = "dcf-file-search-enabled-v1";
export const FILE_SEARCH_START_DIRECTORY_KEY = "dcf-file-search-start-directory-v1";
export const FILE_SEARCH_SETTINGS_CHANGED_EVENT = "file-search-settings-changed";
export const DEFAULT_FILE_SEARCH_START_DIRECTORY = "~/Documents";

export function readFileSearchEnabled(storage = globalThis.localStorage) {
  try { return storage?.getItem(FILE_SEARCH_ENABLED_KEY) !== "false"; }
  catch { return true; }
}

export function saveFileSearchEnabled(enabled, storage = globalThis.localStorage) {
  const value = enabled !== false;
  storage.setItem(FILE_SEARCH_ENABLED_KEY, String(value));
  return value;
}

export function normalizeFileSearchStartingDirectory(value) {
  const path = String(value || "").trim();
  if (!path || path.includes("\0") || !(path.startsWith("/") || path.startsWith("~/") || path === "~")) {
    throw new Error("Enter an absolute directory path or a path starting with ~/.");
  }
  return path;
}

export function readFileSearchStartingDirectory(storage = globalThis.localStorage) {
  try {
    const saved = storage?.getItem(FILE_SEARCH_START_DIRECTORY_KEY);
    if (saved) return normalizeFileSearchStartingDirectory(saved);
  } catch { /* Use Documents if settings are unavailable or invalid. */ }
  return DEFAULT_FILE_SEARCH_START_DIRECTORY;
}

export function saveFileSearchStartingDirectory(value, storage = globalThis.localStorage) {
  const path = normalizeFileSearchStartingDirectory(value);
  storage.setItem(FILE_SEARCH_START_DIRECTORY_KEY, path);
  return path;
}

export const FILE_SEARCH_TYPES = fileTypes;
export const ADOBE_FILE_SEARCH_TYPES = FILE_SEARCH_TYPES.filter((type) => type.adobe);

export const FILE_SEARCH_FAVORITES_KEY = "dcf-file-search-favorite-types-v1";
export const DEFAULT_FILE_SEARCH_FAVORITES = ["adobe", "images", "documents", "pdf", "code"];

function validFavoriteTypes(ids) {
  return [...new Set(ids.filter((id) => id !== "all" && FILE_SEARCH_TYPES.some((type) => type.id === id)))];
}

export function readFileSearchFavorites(storage = globalThis.localStorage) {
  try {
    const saved = JSON.parse(storage?.getItem(FILE_SEARCH_FAVORITES_KEY) ?? "null");
    if (Array.isArray(saved)) return validFavoriteTypes(saved);
  } catch { /* Use common file types if settings are unavailable. */ }
  return [...DEFAULT_FILE_SEARCH_FAVORITES];
}

export function saveFileSearchFavorites(ids, storage = globalThis.localStorage) {
  const favorites = validFavoriteTypes(ids);
  storage.setItem(FILE_SEARCH_FAVORITES_KEY, JSON.stringify(favorites));
  return favorites;
}

export function selectedFileSearchTypes(value) {
  const ids = Array.isArray(value) ? value : value ? [value] : [];
  return ids.includes("all") ? [] : validFavoriteTypes(ids);
}

export function toggleFileSearchType(value, id) {
  if (id === "all") return [];
  const selected = selectedFileSearchTypes(value);
  return selected.includes(id) ? selected.filter((item) => item !== id) : selectedFileSearchTypes([...selected, id]);
}

export function quickFileSearchTypes(selected, favorites) {
  const ids = [...new Set(["all", ...validFavoriteTypes(favorites), ...selectedFileSearchTypes(selected)])];
  return ids.map((id) => FILE_SEARCH_TYPES.find((type) => type.id === id)).filter(Boolean);
}

// Prefer a specific format icon; parent groups also include their child formats during search.
export function fileSearchTypeForEntry(entry) {
  if (entry.isDirectory) return null;
  const name = entry.name || "";
  const extension = name.includes(".") ? name.split(".").at(-1).toLowerCase() : "";
  return FILE_SEARCH_TYPES.find((type) => type.extensions.includes(extension)) || FILE_SEARCH_TYPES[0];
}

export function normalizeFileSearchExclusions(text) {
  const entries = [...new Set(text.split("\n").map((line) => line.trim()).filter(Boolean))];
  if (entries.some((entry) => entry.includes("\0") || (entry.includes("/") && !entry.startsWith("/")))) {
    throw new Error("Use a directory name or an absolute path for each exclusion.");
  }
  return entries;
}

export function readFileSearchExclusions(storage = globalThis.localStorage) {
  try {
    const stored = JSON.parse(storage?.getItem(FILE_SEARCH_EXCLUSIONS_KEY) ?? "null");
    if (Array.isArray(stored) && stored.every((entry) => typeof entry === "string")) {
      return normalizeFileSearchExclusions(stored.join("\n"));
    }
  } catch { /* Use defaults if settings are unavailable or invalid. */ }
  return [...DEFAULT_FILE_SEARCH_EXCLUSIONS];
}

export function saveFileSearchExclusions(exclusions, storage = globalThis.localStorage) {
  storage.setItem(FILE_SEARCH_EXCLUSIONS_KEY, JSON.stringify(exclusions));
}

export function directoryBreadcrumbs(path) {
  if (!path) return [];
  const parts = path.split("/").filter(Boolean);
  return [{ name: "Mac", path: "/" }, ...parts.map((name, index) => ({ name, path: `/${parts.slice(0, index + 1).join("/")}` }))];
}

export function supportsFileSearch(
  desktop = Boolean(globalThis.window?.__TAURI_INTERNALS__),
  platform = globalThis.navigator?.userAgentData?.platform || globalThis.navigator?.platform || "",
) {
  return desktop && /mac/i.test(platform);
}

// A wildcard-only filename means "any name", just like the empty field.
export function normalizeFileSearchQuery(query) {
  return /^\*+$/.test(query.trim()) ? "" : query;
}

export const emptyFileSearch = () => ({ results: [], truncated: false, loading: false, error: "", searched: false, scannedCount: 0, skippedCount: 0, cancelled: false });

export function fileSearchDateBounds(from, to) {
  for (const date of [from, to].filter(Boolean)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || formatLocalDate(parseLocalDate(date)) !== date) throw new Error("Enter a valid date.");
  }
  if (from && to && from > to) throw new Error("The start date must be on or before the end date.");
  return {
    dateAfter: from ? localDayBounds(from).startAt : null,
    dateBefore: to ? localDayBounds(to).endAt : null,
  };
}

export function fileSearchTimeline(from, to, today = formatLocalDate()) {
  const day = (date) => {
    const [year, month, day] = date.split("-").map(Number);
    return Date.UTC(year, month - 1, day) / 86400000;
  };
  const min = day([addDays(today, -365), from, to].filter(Boolean).sort()[0]);
  const max = day([today, from, to].filter(Boolean).sort().at(-1));
  return { min, max, value: [from ? day(from) : min, to ? day(to) : max] };
}

export function timelineDayDate(day) {
  return new Date(day * 86400000).toISOString().slice(0, 10);
}

export function timelineDateRange([from, to], { min, max }) {
  if (from === min && to === max) return { from: "", to: "" };
  return { from: timelineDayDate(from), to: timelineDayDate(to) };
}

export function removeFileSearchEntries(entries, path) {
  const prefix = `${path.replace(/\/$/, "")}/`;
  return entries.filter(entry => entry.path !== path && !entry.path.startsWith(prefix));
}

export function replaceFileSearchEntry(entries, path, replacement) {
  const seen = new Set();
  return entries.map(entry => entry.path === path ? replacement : entry).filter(entry => {
    if (seen.has(entry.path)) return false;
    seen.add(entry.path);
    return true;
  });
}

export function validateFileSearchRename(name) {
  if (!name.trim() || [".", ".."].includes(name) || /[/\x00-\x1f\x7f]/.test(name)) throw new Error("Enter a filename without slashes or control characters.");
  return name;
}

export function fileSearchRenameSelectionEnd(name) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? dot : name.length;
}

export function fileSearchSelection(entries, selectedPath, previousIndex = 0) {
  if (entries.some(entry => entry.path === selectedPath)) return selectedPath;
  return entries[Math.max(0, Math.min(previousIndex, entries.length - 1))]?.path ?? null;
}

export function fileSearchSelectionRange(entries, anchorPath, targetPath) {
  const target = entries.findIndex(entry => entry.path === targetPath);
  if (target < 0) return [];
  const found = entries.findIndex(entry => entry.path === anchorPath);
  const anchor = found < 0 ? target : found;
  return entries.slice(Math.min(anchor, target), Math.max(anchor, target) + 1).map(entry => entry.path);
}

export function fileSearchNavigationIndex(key, index, length) {
  if (!length) return -1;
  if (key === "Home") return 0;
  if (key === "End") return length - 1;
  return Math.max(0, Math.min(length - 1, index + (key === "ArrowUp" ? -1 : 1)));
}

// Invalidate synchronously on input, including before the next debounce starts.
export function createFileSearchController(search, publish, { schedule = setTimeout, cancel = clearTimeout } = {}) {
  let generation = 0;
  let timer;
  let running;
  let latest = emptyFileSearch();
  const removed = new Set();
  const replacements = new Map();
  const emit = (state) => {
    for (const [path, replacement] of replacements) state = { ...state, results: replaceFileSearchEntry(state.results, path, replacement) };
    for (const path of removed) state = { ...state, results: removeFileSearchEntries(state.results, path) };
    latest = state;
    publish(state);
  };
  return {
    setQuery(query, options = {}) {
      query = normalizeFileSearchQuery(query);
      const current = ++generation;
      removed.clear();
      replacements.clear();
      cancel(timer);
      running?.abort();
      const active = Boolean(query.trim() || options.dateAfter != null || options.dateBefore != null || selectedFileSearchTypes(options.fileTypes ?? options.fileType).length);
      emit({ ...emptyFileSearch(), loading: active });
      if (!active) return;
      timer = schedule(async () => {
        const request = new AbortController();
        running = request;
        try {
          const result = await search(query, options, (result) => {
            if (current === generation && running === request && !request.signal.aborted) emit({ ...emptyFileSearch(), ...result, loading: true, searched: true });
          }, request.signal);
          if (current === generation) emit({ ...emptyFileSearch(), ...result, loading: false, error: "", searched: true });
        } catch (error) {
          if (current === generation) emit({ ...latest, loading: false, searched: true, error: error?.message || String(error) });
        } finally {
          if (running === request) running = null;
        }
      }, 300);
    },
    remove(path) {
      removed.add(path);
      emit(latest);
    },
    rename(path, entry) {
      replacements.set(path, entry);
      emit(latest);
    },
    stop() {
      generation += 1;
      cancel(timer);
      running?.abort();
      emit({ ...latest, loading: false, searched: true, cancelled: true });
    },
    dispose() {
      generation += 1;
      cancel(timer);
      running?.abort();
    },
  };
}

const fileTimestampFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
export function formatFileSearchTimestamp(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : fileTimestampFormatter.format(date);
}

export const FILE_SEARCH_SORT_OPTIONS = [
  { value: "auto", label: "Auto" },
  { value: "name-asc", label: "Name (A–Z)" },
  { value: "name-desc", label: "Name (Z–A)" },
  { value: "created-desc", label: "Created (newest first)" },
  { value: "created-asc", label: "Created (oldest first)" },
  { value: "modified-desc", label: "Modified (newest first)" },
  { value: "modified-asc", label: "Modified (oldest first)" },
];
const fileNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export function fileSearchEntryDirectory(entry) {
  const path = entry.path || "";
  const separator = path.lastIndexOf("/");
  return separator <= 0 ? "/" : path.slice(0, separator);
}

export function sortFileSearchEntries(entries, order = "auto") {
  const [field, direction] = (FILE_SEARCH_SORT_OPTIONS.some(option => option.value === order) ? order : "name-asc").split("-");
  const sign = direction === "desc" ? -1 : 1;
  return [...entries].sort((a, b) => {
    const names = fileNameCollator.compare(a.name, b.name) || fileNameCollator.compare(a.path, b.path);
    if (field === "auto") {
      const left = fileSearchEntryDirectory(a), right = fileSearchEntryDirectory(b);
      const depth = path => path.split("/").filter(Boolean).length;
      return depth(left) - depth(right) || fileNameCollator.compare(left, right) || names;
    }
    if (field === "name") return sign * names;
    const key = field === "created" ? "createdAt" : "modifiedAt";
    const left = a[key], right = b[key];
    const hasLeft = typeof left === "number" && Number.isFinite(left);
    const hasRight = typeof right === "number" && Number.isFinite(right);
    if (hasLeft !== hasRight) return hasLeft ? -1 : 1;
    return (hasLeft ? sign * (left - right) : 0) || names;
  });
}

// Keep explicit name/date ordering intact by grouping only consecutive entries.
export function groupFileSearchEntries(entries) {
  const groups = [];
  for (const entry of entries) {
    const directory = fileSearchEntryDirectory(entry);
    let group = groups.at(-1);
    if (!group || group.directory !== directory) {
      group = { directory, entries: [] };
      groups.push(group);
    }
    group.entries.push(entry);
  }
  return groups;
}
