import test from "node:test";
import assert from "node:assert/strict";
import { createFileSearchController, directoryBreadcrumbs, fileSearchDateBounds, fileSearchTimeline, timelineDayDate, timelineDateRange, normalizeFileSearchExclusions, readFileSearchExclusions, saveFileSearchExclusions, supportsFileSearch, ADOBE_FILE_SEARCH_TYPES, FILE_SEARCH_TYPES, fileSearchTypeForEntry, readFileSearchStartingDirectory, saveFileSearchStartingDirectory, readFileSearchFavorites, saveFileSearchFavorites, quickFileSearchTypes, selectedFileSearchTypes, toggleFileSearchType } from "./fileSearch.js";

test("favorite types persist, reject stale IDs, and preserve an explicitly empty list", () => {
  let saved = null;
  const storage = { getItem: () => saved, setItem: (key, value) => { saved = value; } };
  assert.deepEqual(readFileSearchFavorites(storage), ["adobe", "images", "documents", "pdf", "code"]);
  saveFileSearchFavorites(["audio", "audio", "all", "unknown", "png"], storage);
  assert.deepEqual(readFileSearchFavorites(storage), ["audio", "png"]);
  saveFileSearchFavorites([], storage);
  assert.deepEqual(readFileSearchFavorites(storage), []);
  saved = "invalid JSON";
  assert.deepEqual(readFileSearchFavorites(storage), ["adobe", "images", "documents", "pdf", "code"]);
});

test("quick types keep All file types and the current selection accessible after unpinning", () => {
  assert.deepEqual(quickFileSearchTypes("video", ["images", "pdf"]).map((type) => type.id), ["all", "images", "pdf", "video"]);
  assert.deepEqual(quickFileSearchTypes("images", ["images", "pdf"]).map((type) => type.id), ["all", "images", "pdf"]);
  assert.deepEqual(quickFileSearchTypes("audio", []).map((type) => type.id), ["all", "audio"]);
  assert.deepEqual(quickFileSearchTypes("all", []).map((type) => type.id), ["all"]);
});

test("Adobe suite and individual applications are available to favorite with matching file icons", () => {
  assert.equal(quickFileSearchTypes("all", readFileSearchFavorites({ getItem: () => null }))[1].id, "adobe");
  for (const type of ADOBE_FILE_SEARCH_TYPES) {
    assert.equal(FILE_SEARCH_TYPES.find((entry) => entry.id === type.id), type);
    for (const extension of type.extensions) {
      assert.equal(fileSearchTypeForEntry({ name: `Document.${extension.toUpperCase()}`, isDirectory: false }).id, type.id);
    }
  }
  let saved;
  const storage = { getItem: () => saved, setItem: (key, value) => { saved = value; } };
  saveFileSearchFavorites(["adobe", "photoshop", "illustrator", "indesign"], storage);
  assert.deepEqual(readFileSearchFavorites(storage), ["adobe", "photoshop", "illustrator", "indesign"]);
});

test("starting directory defaults to Documents, persists valid overrides, and rejects relative paths", () => {
  let saved = null;
  const storage = { getItem: () => saved, setItem: (key, value) => { saved = value; } };
  assert.equal(readFileSearchStartingDirectory(storage), "~/Documents");
  assert.equal(saveFileSearchStartingDirectory(" /Users/me/Projects ", storage), "/Users/me/Projects");
  assert.equal(readFileSearchStartingDirectory(storage), "/Users/me/Projects");
  assert.throws(() => saveFileSearchStartingDirectory("relative/path", storage), /absolute directory/);
  assert.equal(saved, "/Users/me/Projects");
  saved = "invalid relative path";
  assert.equal(readFileSearchStartingDirectory(storage), "~/Documents");
});

test("file type labels and display icons cover common formats without classifying directories", () => {
  assert.equal(new Set(FILE_SEARCH_TYPES.map((type) => type.id)).size, FILE_SEARCH_TYPES.length);
  for (const [name, id] of [["Photo.JPG", "jpeg"], ["image.HEIC", "images"], ["report.pdf", "pdf"], ["data.csv", "spreadsheets"], ["app.tsx", "code"], ["archive.tar.gz", "archives"], ["unknown", "all"]]) {
    assert.equal(fileSearchTypeForEntry({ name, isDirectory: false }).id, id);
  }
  assert.equal(fileSearchTypeForEntry({ name: "folder.png", isDirectory: true }), null);
});

test("file type alone starts a search and resetting All file types clears stale results", async () => {
  const f = fixture();
  f.controller.setQuery("", { fileType: "images", showHidden: false });
  const calls = await f.tick();
  assert.equal(f.pending.length, 1);
  f.controller.setQuery("", { fileType: "all", showHidden: true });
  f.pending[0].resolve({ results: [{ path: "/old.png" }] });
  await Promise.all(calls);
  assert.deepEqual(f.states.at(-1).results, []);
  assert.equal(f.states.at(-1).loading, false);
});

test("dragging both handles to the outer edges removes date bounds like All time", () => {
  for (const timeline of [fileSearchTimeline("", "", "2026-12-04"), fileSearchTimeline("2020-01-01", "2027-01-01", "2026-12-04")]) {
    const range = timelineDateRange([timeline.min, timeline.max], timeline);
    assert.deepEqual(range, { from: "", to: "" });
    assert.deepEqual(fileSearchDateBounds(range.from, range.to), { dateAfter: null, dateBefore: null });
    for (const value of [[timeline.min + 1, timeline.max], [timeline.min, timeline.max - 1]]) {
      const partial = timelineDateRange(value, timeline);
      assert.equal(partial.from, timelineDayDate(value[0]));
      assert.equal(partial.to, timelineDayDate(value[1]));
    }
  }
});

test("date range includes complete local days, supports open bounds, and rejects invalid dates", () => {
  assert.deepEqual(fileSearchDateBounds("2026-03-29", "2026-03-29"), {
    dateAfter: new Date(2026, 2, 29).getTime(), dateBefore: new Date(2026, 2, 30).getTime(),
  });
  assert.deepEqual(fileSearchDateBounds("", ""), { dateAfter: null, dateBefore: null });
  assert.equal(fileSearchDateBounds("2026-01-01", "").dateBefore, null);
  assert.equal(fileSearchDateBounds("", "2026-01-01").dateAfter, null);
  assert.throws(() => fileSearchDateBounds("2026-12-02", "2026-12-01"), /start date/);
  assert.throws(() => fileSearchDateBounds("2026-02-30", ""), /valid date/);
});

test("timeline spans the past year and expands to include older or future dates", () => {
  let timeline = fileSearchTimeline("", "", "2026-12-04");
  assert.equal(timelineDayDate(timeline.min), "2025-12-04");
  assert.equal(timelineDayDate(timeline.max), "2026-12-04");
  timeline = fileSearchTimeline("2020-01-01", "2027-01-01", "2026-12-04");
  assert.equal(timelineDayDate(timeline.min), "2020-01-01");
  assert.equal(timelineDayDate(timeline.max), "2027-01-01");
  assert.deepEqual(timeline.value, [timeline.min, timeline.max]);
});

test("exclusions default, validate, and preserve an explicitly empty saved list", () => {
  let value = null;
  const storage = { getItem: () => value, setItem: (key, next) => { value = next; } };
  assert.deepEqual(readFileSearchExclusions(storage), ["vendor", "node_modules"]);
  assert.deepEqual(normalizeFileSearchExclusions(" vendor\nnode_modules\nvendor\n/Users/me/Archive/\n"), ["vendor", "node_modules", "/Users/me/Archive/"]);
  assert.throws(() => normalizeFileSearchExclusions("relative/path"), /absolute path/);
  assert.throws(() => normalizeFileSearchExclusions("bad\0name"), /absolute path/);
  saveFileSearchExclusions([], storage);
  assert.deepEqual(readFileSearchExclusions(storage), []);
  value = "invalid JSON";
  assert.deepEqual(readFileSearchExclusions(storage), ["vendor", "node_modules"]);
});

test("directory breadcrumbs include root and every parent", () => {
  assert.deepEqual(directoryBreadcrumbs("/"), [{ name: "Mac", path: "/" }]);
  assert.deepEqual(directoryBreadcrumbs("/Users/me/Projects"), [
    { name: "Mac", path: "/" }, { name: "Users", path: "/Users" },
    { name: "me", path: "/Users/me" }, { name: "Projects", path: "/Users/me/Projects" },
  ]);
});

function fixture() {
  const pending = [];
  const states = [];
  const timers = new Map();
  let nextId = 0;
  const controller = createFileSearchController((query) => new Promise((resolve, reject) => pending.push({ query, resolve, reject })),
    (state) => states.push(state), {
      schedule(callback, delay) {
        assert.equal(delay, 300);
        timers.set(++nextId, callback);
        return nextId;
      },
      cancel(id) { timers.delete(id); },
    });
  return { controller, pending, states, async tick() {
    const callbacks = [...timers.values()];
    timers.clear();
    return callbacks.map((callback) => callback());
  } };
}

test("searches only the last debounced input and preserves literal Unicode input", async () => {
  const f = fixture();
  f.controller.setQuery("old");
  f.controller.setQuery("résumé *?\"\n.txt");
  const callbacks = await f.tick();
  assert.deepEqual(f.pending.map((p) => p.query), ["résumé *?\"\n.txt"]);
  f.pending[0].resolve({ results: [{ path: "/tmp/file" }], truncated: true });
  await Promise.all(callbacks);
  assert.equal(f.states.at(-1).truncated, true);
  assert.equal(f.states.at(-1).loading, false);
});

test("ignores old responses immediately after new input and after clearing", async () => {
  const f = fixture();
  f.controller.setQuery("first");
  const first = await f.tick();
  f.controller.setQuery("second");
  f.pending[0].resolve({ results: [{ path: "/old" }] });
  await Promise.all(first);
  assert.deepEqual(f.states.at(-1).results, []);
  assert.equal(f.states.at(-1).loading, true);
  const second = await f.tick();
  f.controller.setQuery("");
  f.pending[1].reject(new Error("old error"));
  await Promise.all(second);
  assert.equal(f.states.at(-1).error, "");
  assert.equal(f.states.at(-1).loading, false);
  assert.deepEqual(f.states.at(-1).results, []);
});

test("reports current errors and ignores responses after disposal", async () => {
  const f = fixture();
  f.controller.setQuery("file");
  let callbacks = await f.tick();
  f.pending[0].reject(new Error("Directory unavailable"));
  await Promise.all(callbacks);
  assert.equal(f.states.at(-1).error, "Directory unavailable");
  f.controller.setQuery("again");
  callbacks = await f.tick();
  const count = f.states.length;
  f.controller.dispose();
  f.pending[1].resolve({ results: [] });
  await Promise.all(callbacks);
  assert.equal(f.states.length, count);
});

test("requires a Mac desktop runtime", () => {
  assert.equal(supportsFileSearch(true, "MacIntel"), true);
  assert.equal(supportsFileSearch(false, "MacIntel"), false);
  assert.equal(supportsFileSearch(true, "Win32"), false);
});

test("date-only searches run with an empty filename and can be cleared", async () => {
  const f = fixture();
  f.controller.setQuery("", { dateAfter: 0 });
  const callbacks = await f.tick();
  assert.equal(f.pending.length, 1);
  assert.equal(f.pending[0].query, "");
  f.controller.setQuery("", { dateAfter: null, dateBefore: null });
  f.pending[0].resolve({ results: [{ path: "/stale" }] });
  await Promise.all(callbacks);
  assert.deepEqual(f.states.at(-1).results, []);
  assert.equal(f.states.at(-1).loading, false);
});

test("search scope and exclusions change even when query stays the same", async () => {
  const pending = [];
  const states = [];
  const timers = new Map();
  let id = 0;
  const controller = createFileSearchController((query, options) => new Promise((resolve) => pending.push({ query, options, resolve })), (state) => states.push(state), {
    schedule(callback) { timers.set(++id, callback); return id; },
    cancel(id) { timers.delete(id); },
  });
  controller.setQuery("file", { directory: "/old", recursive: true, exclusions: [] });
  const first = [...timers.values()][0]();
  controller.setQuery("file", { directory: "/new", recursive: false, exclusions: ["vendor"] });
  const second = [...timers.values()].at(-1)();
  pending[1].resolve({ results: [{ path: "/new/file" }], truncated: false });
  await second;
  pending[0].resolve({ results: [{ path: "/old/file" }] });
  await first;
  assert.deepEqual(pending[1].options, { directory: "/new", recursive: false, exclusions: ["vendor"] });
  assert.equal(states.at(-1).results[0].path, "/new/file");
});

test("streamed matches remain visible on stop and stale updates cannot restart a finished search", async () => {
  const timers = new Map();
  const pending = [];
  const states = [];
  let id = 0;
  const controller = createFileSearchController((query, options, progress, signal) => new Promise((resolve) => pending.push({ query, progress, signal, resolve })), (state) => states.push(state), {
    schedule(callback) { timers.set(++id, callback); return id; }, cancel(id) { timers.delete(id); },
  });
  controller.setQuery("", { fileType: "images" });
  const first = [...timers.values()].at(-1)();
  pending[0].progress({ results: [{ path: "/photo.JPG" }], scannedCount: 50 });
  assert.equal(states.at(-1).loading, true);
  assert.equal(states.at(-1).scannedCount, 50);
  controller.stop();
  assert.equal(pending[0].signal.aborted, true);
  assert.equal(states.at(-1).results[0].path, "/photo.JPG");
  assert.equal(states.at(-1).cancelled, true);
  pending[0].progress({ results: [{ path: "/stale.png" }] });
  pending[0].resolve({ results: [] });
  await first;
  assert.equal(states.at(-1).results[0].path, "/photo.JPG");
  controller.setQuery("new");
  const second = [...timers.values()].at(-1)();
  pending[1].resolve({ results: [{ path: "/new.png" }] });
  await second;
  pending[1].progress({ results: [{ path: "/late.png" }] });
  assert.equal(states.at(-1).loading, false);
  assert.equal(states.at(-1).results[0].path, "/new.png");
});

test("editing input aborts the native scan before the next debounce starts", async () => {
  let callback;
  let request;
  const controller = createFileSearchController((query, options, progress, signal) => new Promise((resolve) => { request = { signal, resolve }; }), () => {}, {
    schedule(next) { callback = next; return 1; }, cancel() {},
  });
  controller.setQuery("first"); const pending = callback();
  controller.setQuery("second");
  assert.equal(request.signal.aborted, true);
  request.resolve({ results: [] }); await pending;
  controller.dispose();
});

test("native IPC forwards progress, cancels the matching request, and ignores late channel messages", async () => {
  const { api } = await import("./api.js");
  const previous = globalThis.window;
  let callback;
  let resolveSearch;
  let searchArgs;
  const calls = [];
  globalThis.window = { __TAURI_INTERNALS__: {
    transformCallback(next) { callback = next; return 1; },
    unregisterCallback() {},
    invoke(command, args) {
      calls.push({ command, args });
      if (command === "search_files") { searchArgs = args; return new Promise((resolve) => { resolveSearch = resolve; }); }
      // Icons must not hold up either progress or completion.
      if (command === "file_search_icons") return new Promise(() => {});
      return Promise.resolve();
    },
  } };
  try {
    const abort = new AbortController();
    const updates = [];
    const pending = api.searchFiles({ query: "", directory: "/tmp", fileType: "images" }, { onProgress: (result) => updates.push(result), signal: abort.signal });
    callback({ index: 0, message: { results: [{ path: "/tmp/photo.JPG" }], scannedCount: 20 } });
    assert.equal(updates[0].results[0].path, "/tmp/photo.JPG");
    assert.equal(calls.some(({ command }) => command === "file_search_icons"), false);
    abort.abort();
    const cancel = calls.find(({ command }) => command === "cancel_file_search");
    assert.equal(cancel.args.requestId, searchArgs.requestId);
    resolveSearch({ results: [], cancelled: true });
    await pending;
    assert.equal(calls.some(({ command }) => command === "file_search_icons"), false);
    callback({ index: 1, message: { results: [{ path: "/late.png" }] } });
    assert.equal(updates.length, 1);
  } finally { globalThis.window = previous; }
});

test("result timestamps include date and time and unavailable timestamps stay empty", async () => {
  const { formatFileSearchTimestamp } = await import("./fileSearch.js");
  assert.equal(formatFileSearchTimestamp(null), "—");
  assert.equal(formatFileSearchTimestamp(undefined), "—");
  assert.equal(formatFileSearchTimestamp(NaN), "—");
  assert.equal(formatFileSearchTimestamp(1700000000000), new Intl.DateTimeFormat(undefined, {dateStyle: "medium", timeStyle: "short"}).format(1700000000000));
});

test("quick type selection toggles independently and All clears every selection", () => {
  let value = toggleFileSearchType([], "adobe");
  value = toggleFileSearchType(value, "pdf");
  assert.deepEqual(value, ["adobe", "pdf"]);
  assert.deepEqual(quickFileSearchTypes(value, []).map(type => type.id), ["all", "adobe", "pdf"]);
  value = toggleFileSearchType(value, "adobe");
  assert.deepEqual(value, ["pdf"]);
  assert.deepEqual(toggleFileSearchType(value, "pdf"), []);
  assert.deepEqual(toggleFileSearchType(value, "all"), []);
  assert.deepEqual(selectedFileSearchTypes(["all", "pdf"]), []);
});

test("multiple types trigger a search without a filename, clearing types returns to browsing", async () => {
  const calls = [];
  const tasks = [];
  const states = [];
  const controller = createFileSearchController(async (query, options) => { calls.push(options); return { results: [], truncated: false }; }, state => states.push(state), {schedule: task => {tasks.push(task);}, cancel: () => {}});
  controller.setQuery("", {fileTypes: ["adobe", "pdf"]});
  await tasks.shift()();
  assert.deepEqual(calls[0].fileTypes, ["adobe", "pdf"]);
  controller.setQuery("", {fileTypes: []});
  assert.equal(states.at(-1).loading, false);
  assert.equal(tasks.length, 0);
});

test("sorting uses natural names, both date directions, and puts unavailable dates last without changing input", async () => {
  const { sortFileSearchEntries } = await import("./fileSearch.js");
  const entries = [
    { name: "file10", path: "/10", createdAt: 20, modifiedAt: 10 },
    { name: "file2", path: "/2", createdAt: 10, modifiedAt: 20 },
    { name: "file1", path: "/1", createdAt: null, modifiedAt: null },
  ];
  const names = order => sortFileSearchEntries(entries, order).map(entry => entry.name);
  assert.deepEqual(names("name-asc"), ["file1", "file2", "file10"]);
  assert.deepEqual(names("name-desc"), ["file10", "file2", "file1"]);
  assert.deepEqual(names("created-desc"), ["file10", "file2", "file1"]);
  assert.deepEqual(names("created-asc"), ["file2", "file10", "file1"]);
  assert.deepEqual(names("modified-desc"), ["file2", "file10", "file1"]);
  assert.deepEqual(names("modified-asc"), ["file10", "file2", "file1"]);
  assert.deepEqual(entries.map(entry => entry.name), ["file10", "file2", "file1"]);
});

test("Auto groups files by directory with less nested directories first", async () => {
  const { sortFileSearchEntries, fileSearchEntryDirectory, FILE_SEARCH_SORT_OPTIONS } = await import("./fileSearch.js");
  const entries = [
    { name: "nested.txt", path: "/Documents/Z/deeper/nested.txt" },
    { name: "b.txt", path: "/Documents/B/b.txt" },
    { name: "z.txt", path: "/Documents/z.txt" },
    { name: "a.txt", path: "/Documents/B/a.txt" },
    { name: "root.txt", path: "/root.txt" },
    { name: "sibling.txt", path: "/Documents/A/sibling.txt" },
  ];
  const sorted = sortFileSearchEntries(entries);
  assert.deepEqual(sorted.map(entry => entry.name), ["root.txt", "z.txt", "sibling.txt", "a.txt", "b.txt", "nested.txt"]);
  assert.equal(FILE_SEARCH_SORT_OPTIONS[0].value, "auto");
  assert.equal(fileSearchEntryDirectory(entries[4]), "/");
  assert.deepEqual(sorted.map(fileSearchEntryDirectory), ["/", "/Documents", "/Documents/A", "/Documents/B", "/Documents/B", "/Documents/Z/deeper"]);
  assert.equal(entries[0].name, "nested.txt");
});

test("directory accordion groups preserve result order and separate repeated directory runs", async () => {
  const { groupFileSearchEntries } = await import("./fileSearch.js");
  const entries = [
    { path: "/Documents/a.txt" },
    { path: "/Documents/b.txt" },
    { path: "/Documents/sub/c.txt" },
    { path: "/Documents/d.txt" },
  ];
  const groups = groupFileSearchEntries(entries);
  assert.deepEqual(groups.map(group => [group.directory, group.entries.length]), [["/Documents", 2], ["/Documents/sub", 1], ["/Documents", 1]]);
  assert.deepEqual(groups.flatMap(group => group.entries), entries);
  assert.deepEqual(groupFileSearchEntries([]), []);
});

test("removal filters streamed and final results without restarting or cancelling the search", async () => {
  let progress, finish, requestSignal, calls = 0, task;
  const states = [];
  const controller = createFileSearchController((query, options, onProgress, signal) => {
    calls++;
    progress = onProgress;
    requestSignal = signal;
    return new Promise(resolve => { finish = resolve; });
  }, state => states.push(state), { schedule: callback => { task = callback; }, cancel() {} });
  controller.setQuery("file");
  const running = task();
  const entries = [{ path: "/a/file" }, { path: "/a/file2" }, { path: "/b/file" }];
  progress({ results: entries, scannedCount: 90, skippedCount: 2, truncated: true });
  controller.remove("/a/file");
  assert.deepEqual(states.at(-1).results, entries.slice(1));
  assert.equal(states.at(-1).loading, true);
  assert.equal(states.at(-1).scannedCount, 90);
  assert.equal(states.at(-1).skippedCount, 2);
  assert.equal(states.at(-1).truncated, true);
  assert.equal(requestSignal.aborted, false);
  progress({ results: entries, scannedCount: 100 });
  assert.deepEqual(states.at(-1).results, entries.slice(1));
  finish({ results: entries, scannedCount: 105 });
  await running;
  assert.deepEqual(states.at(-1).results, entries.slice(1));
  assert.equal(calls, 1);
  controller.remove("/b");
  assert.deepEqual(states.at(-1).results, [entries[1]]);
  assert.equal(states.at(-1).loading, false);
  assert.equal(states.at(-1).scannedCount, 105);
  controller.setQuery("file");
  const again = task();
  finish({ results: entries });
  await again;
  assert.deepEqual(states.at(-1).results, entries);
});

test("removing directories respects path boundaries", async () => {
  const { removeFileSearchEntries } = await import("./fileSearch.js");
  const entries = ["/a", "/a/file", "/a/sub/file", "/ab/file"].map(path => ({ path }));
  assert.deepEqual(removeFileSearchEntries(entries, "/a"), [entries[3]]);
});

test("selection survives sorting and streaming and falls back to the next or previous neighbor", async () => {
  const { fileSearchSelection } = await import("./fileSearch.js");
  const entries = ["a", "b", "c"].map(path => ({ path }));
  assert.equal(fileSearchSelection(entries.toReversed(), "b", 1), "b");
  assert.equal(fileSearchSelection([...entries, { path: "d" }], "b", 1), "b");
  assert.equal(fileSearchSelection([entries[0], entries[2]], "b", 1), "c");
  assert.equal(fileSearchSelection(entries.slice(0, 2), "c", 2), "b");
  assert.equal(fileSearchSelection([], "c", 2), null);
});

test("keyboard navigation follows visible order and stops at boundaries", async () => {
  const { fileSearchNavigationIndex: move } = await import("./fileSearch.js");
  assert.equal(move("ArrowDown", -1, 3), 0);
  assert.equal(move("ArrowUp", 0, 3), 0);
  assert.equal(move("ArrowDown", 2, 3), 2);
  assert.equal(move("ArrowUp", 2, 3), 1);
  assert.equal(move("ArrowDown", 0, 3), 1);
  assert.equal(move("Home", 2, 3), 0);
  assert.equal(move("End", 0, 3), 2);
  assert.equal(move("ArrowDown", 0, 0), -1);
});

test("Shift selection ranges expand, shrink, and reverse around a fixed anchor", async () => {
  const { fileSearchSelectionRange: range } = await import("./fileSearch.js");
  const entries = ["a", "b", "c", "d", "e"].map(path => ({ path }));
  assert.deepEqual(range(entries, "b", "e"), ["b", "c", "d", "e"]);
  assert.deepEqual(range(entries, "b", "c"), ["b", "c"]);
  assert.deepEqual(range(entries, "d", "b"), ["b", "c", "d"]);
  assert.deepEqual(range(entries, "b", "a"), ["a", "b"]);
  assert.deepEqual(range(entries, "b", "b"), ["b"]);
});

test("Shift selection uses displayed order, skips collapsed entries, and handles a missing anchor", async () => {
  const { fileSearchSelectionRange: range } = await import("./fileSearch.js");
  const entries = ["e", "c", "a"].map(path => ({ path }));
  assert.deepEqual(range(entries, "e", "a"), ["e", "c", "a"]);
  assert.deepEqual(range(entries, "gone", "c"), ["c"]);
  assert.deepEqual(range(entries, "c", "gone"), []);
  assert.deepEqual(range([], "c", "a"), []);
});

test("wildcard-only input behaves like an empty filename without scheduling a search", async () => {
  const { normalizeFileSearchQuery } = await import("./fileSearch.js");
  const f = fixture();
  for (const query of ["", " ", "*", " * ", "***"]) {
    f.controller.setQuery(query);
    assert.deepEqual(await f.tick(), []);
    assert.equal(f.states.at(-1).loading, false);
    assert.equal(f.states.at(-1).searched, false);
  }
  assert.deepEqual(f.pending, []);
  assert.equal(normalizeFileSearchQuery(" * "), "");
  assert.equal(normalizeFileSearchQuery("*.png"), "*.png");
  assert.equal(normalizeFileSearchQuery("résumé*"), "résumé*");
  f.controller.setQuery("*.png");
  const callbacks = await f.tick();
  assert.equal(f.pending[0].query, "*.png");
  f.pending[0].resolve({ results: [] });
  await Promise.all(callbacks);
});

test("changing an active search to a bare wildcard cancels it and rejects stale results", async () => {
  let task, progress, finish, signal;
  const states = [];
  const controller = createFileSearchController((query, options, onProgress, requestSignal) => {
    progress = onProgress;
    signal = requestSignal;
    return new Promise(resolve => { finish = resolve; });
  }, state => states.push(state), { schedule: callback => { task = callback; }, cancel() {} });
  controller.setQuery("*.png");
  const running = task();
  progress({ results: [{ path: "/test/a.png" }] });
  controller.setQuery("*");
  assert.equal(signal.aborted, true);
  progress({ results: [{ path: "/test/stale.png" }] });
  finish({ results: [{ path: "/test/stale.png" }] });
  await running;
  assert.deepEqual(states.at(-1).results, []);
  assert.equal(states.at(-1).loading, false);
  assert.equal(states.at(-1).searched, false);
});

test("a bare wildcard keeps date and file type filters working like an empty filename", async () => {
  const f = fixture();
  for (const options of [{ dateAfter: 0 }, { fileTypes: ["images"] }]) {
    f.controller.setQuery("*", options);
    const callbacks = await f.tick();
    const request = f.pending.at(-1);
    assert.equal(request.query, "");
    request.resolve({ results: [] });
    await Promise.all(callbacks);
    assert.equal(f.states.at(-1).searched, true);
  }
});

test("rename updates streamed results in place without rescanning or restoring the old path", async () => {
  let task, progress, finish, calls = 0;
  const states = [];
  const controller = createFileSearchController((query, options, report) => {
    calls++;
    progress = report;
    return new Promise(resolve => { finish = resolve; });
  }, state => states.push(state), { schedule: callback => { task = callback; }, cancel() {} });
  controller.setQuery("*.txt");
  const running = task();
  const old = { path: "/test/old.txt", name: "old.txt" };
  const renamed = { ...old, path: "/test/new.txt", name: "new.txt" };
  progress({ results: [old], scannedCount: 20 });
  controller.rename(old.path, renamed);
  assert.deepEqual(states.at(-1).results, [renamed]);
  assert.equal(states.at(-1).scannedCount, 20);
  assert.equal(states.at(-1).loading, true);
  progress({ results: [old, renamed], scannedCount: 30 });
  assert.deepEqual(states.at(-1).results, [renamed]);
  finish({ results: [old] });
  await running;
  assert.deepEqual(states.at(-1).results, [renamed]);
  assert.equal(calls, 1);
  controller.remove(renamed.path);
  assert.deepEqual(states.at(-1).results, []);
});

test("filename editing selects the stem and rejects path traversal", async () => {
  const { validateFileSearchRename: validate, fileSearchRenameSelectionEnd: end } = await import("./fileSearch.js");
  assert.equal(end("report.pdf"), 6);
  assert.equal(end("archive.tar.gz"), 11);
  assert.equal(end(".gitignore"), 10);
  assert.equal(end("README"), 6);
  assert.equal(validate("Résumé 100%.txt"), "Résumé 100%.txt");
  for (const name of ["", " ", ".", "..", "../escape", "a/b", "bad\0name"]) assert.throws(() => validate(name));
});
