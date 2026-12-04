import test from "node:test";
import assert from "node:assert/strict";
import { createFileSearchController, directoryBreadcrumbs, fileSearchDateBounds, fileSearchTimeline, timelineDayDate, timelineDateRange, normalizeFileSearchExclusions, readFileSearchExclusions, saveFileSearchExclusions, supportsFileSearch, ADOBE_FILE_SEARCH_TYPES, FILE_SEARCH_TYPES, fileSearchTypeForEntry, readFileSearchStartingDirectory, saveFileSearchStartingDirectory, readFileSearchFavorites, saveFileSearchFavorites, quickFileSearchTypes } from "./fileSearch.js";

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
      return Promise.resolve();
    },
  } };
  try {
    const abort = new AbortController();
    const updates = [];
    const pending = api.searchFiles({ query: "", directory: "/tmp", fileType: "images" }, { onProgress: (result) => updates.push(result), signal: abort.signal });
    callback({ index: 0, message: { results: [{ path: "/tmp/photo.JPG" }], scannedCount: 20 } });
    assert.equal(updates[0].results[0].path, "/tmp/photo.JPG");
    abort.abort();
    assert.equal(calls[1].command, "cancel_file_search");
    assert.equal(calls[1].args.requestId, searchArgs.requestId);
    resolveSearch({ results: [], cancelled: true });
    await pending;
    callback({ index: 1, message: { results: [{ path: "/late.png" }] } });
    assert.equal(updates.length, 1);
  } finally { globalThis.window = previous; }
});
