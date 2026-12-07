import test from "node:test";
import assert from "node:assert/strict";
import { createFileSearchIconStore, createFileSearchPreviewLoader, createFileSearchVisibilityObserver, FILE_ICON_CACHE_MS } from "./fileSearchVisuals.js";
const flush = () => new Promise((resolve) => setImmediate(resolve));
const entry = (path, iconKey = "type:png") => ({path, iconKey});

test("predecodes system icons once per type and reuses them synchronously across directories for a day", async () => {
  let time = 0;
  const calls = [];
  const decoded = [];
  const store = createFileSearchIconStore({ now: () => time, decode: async (source) => decoded.push(source), loadIcons: async (paths) => {
    calls.push(paths);
    return {icons: {"type:png": "native-png", folder: "native-folder"}, keys: Object.fromEntries(paths.map((path) => [path, path.endsWith("folder") ? "folder" : "type:png"]))};
  }});
  await store.prime([entry("/one.png"), entry("/two.png"), entry("/folder", "folder")]);
  assert.deepEqual(calls, [["/one.png", "/folder"]]);
  assert.deepEqual(decoded, ["native-png", "native-folder"]);
  await store.prime([entry("/another/place.png")]);
  assert.equal(store.peek(entry("/another/place.png")), "native-png");
  time = FILE_ICON_CACHE_MS - 1;
  await store.prime([entry("/last.png")]);
  assert.equal(calls.length, 1);
  time++;
  assert.equal(store.peek(entry("/last.png")), undefined);
  await store.prime([entry("/last.png")]);
  assert.equal(calls.length, 2);
});

test("deduplicates in-flight types and retries failed native icons without publishing replacements", async () => {
  let resolve;
  let calls = 0;
  const store = createFileSearchIconStore({ decode: async () => {}, loadIcons: () => { calls++; return new Promise((done) => {resolve = done;}); } });
  const first = store.prime([entry("/a.png")]);
  const second = store.prime([entry("/b.png")]);
  await flush();
  assert.equal(calls, 1);
  assert.equal(store.peek(entry("/a.png")), undefined);
  resolve({icons:{}});
  await Promise.all([first, second]);
  assert.equal(store.peek(entry("/a.png")), undefined);
  const retry = store.prime([entry("/a.png")]);
  await flush();
  resolve({icons:{"type:png":"native"}});
  await retry;
  assert.equal(store.peek(entry("/b.png")), "native");
});

test("notifies only subscribers for the completed icon after decoding and respects unsubscribe", async () => {
  let finishDecode;
  const store = createFileSearchIconStore({
    loadIcons: async () => ({ icons: { "type:png": "png" } }),
    decode: () => new Promise(resolve => { finishDecode = resolve; }),
  });
  const updates = [];
  const unsubscribe = store.subscribe(entry("/a.png"), () => updates.push(store.peek(entry("/a.png"))));
  const stopOther = store.subscribe(entry("/a.pdf", "type:pdf"), () => updates.push("wrong type"));
  const stopRemoved = store.subscribe(entry("/b.png"), () => updates.push("removed"));
  stopRemoved();
  const task = store.prime([entry("/a.png")]);
  await flush();
  assert.deepEqual(updates, []);
  finishDecode();
  await task;
  assert.deepEqual(updates, ["png"]);
  unsubscribe();
  stopOther();
});

test("batches requests from separate rows, bounds native work, and skips stale navigation", async () => {
  const calls = [];
  const jobs = [];
  let canceled = false;
  const store = createFileSearchIconStore({ decode: async () => {}, loadIcons(paths) {
    calls.push(paths);
    return new Promise(resolve => jobs.push(resolve));
  } });
  const tasks = Array.from({ length: 70 }, (_, index) => store.prime([entry(`/file-${index}`, `path:${index}`)], { canceled: () => canceled }));
  await flush();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].length, 32);
  // A new directory still needs one key that an old queued row requested.
  const retained = store.prime([entry("/file-40", "path:40")]);
  canceled = true;
  jobs[0]({ icons: {} });
  await flush();
  assert.deepEqual(calls[1], ["/file-40"]);
  jobs[1]({ icons: { "path:40": "icon" } });
  await Promise.all([...tasks, retained]);
  assert.equal(calls.length, 2);
  assert.equal(store.peek(entry("/file-40", "path:40")), "icon");
});

test("failed native calls and invalid images can be retried", async () => {
  let calls = 0;
  const store = createFileSearchIconStore({
    loadIcons: async () => {
      if (++calls === 1) throw new Error("native failure");
      return { icons: { "type:png": calls === 2 ? "invalid" : "png" } };
    },
    decode: async source => { if (source === "invalid") throw new Error("decode failure"); },
  });
  await store.prime([entry("/a.png")]);
  assert.equal(store.peek(entry("/a.png")), undefined);
  await store.prime([entry("/a.png")]);
  assert.equal(store.peek(entry("/a.png")), undefined);
  await store.prime([entry("/a.png")]);
  assert.equal(store.peek(entry("/a.png")), "png");
});

test("drains large icon sets in sequential batches of at most 32", async () => {
  const batches = [];
  let active = 0;
  let maximum = 0;
  const store = createFileSearchIconStore({ decode: async () => {}, loadIcons: async paths => {
    maximum = Math.max(maximum, ++active);
    batches.push(paths.length);
    await flush();
    active--;
    return { icons: Object.fromEntries(paths.map(path => [`path:${path}`, path])) };
  } });
  const entries = Array.from({ length: 65 }, (_, index) => entry(`/file-${index}`, `path:/file-${index}`));
  await store.prime(entries);
  assert.deepEqual(batches, [32, 32, 1]);
  assert.equal(maximum, 1);
  assert.equal(store.peek(entries.at(-1)), "/file-64");
});

test("shares visibility observation, loads only intersecting rows, and cleans up old targets", () => {
  const observers = [];
  const observe = createFileSearchVisibilityObserver(callback => {
    const targets = new Set();
    const observer = { callback, targets, observe: target => targets.add(target), unobserve: target => targets.delete(target), disconnect: () => targets.clear() };
    observers.push(observer);
    return observer;
  });
  const visible = {};
  const offscreen = {};
  const calls = [];
  const stopVisible = observe(visible, () => calls.push("visible"));
  const stopOffscreen = observe(offscreen, () => calls.push("offscreen"));
  assert.equal(observers.length, 1);
  observers[0].callback([{ target: offscreen, isIntersecting: false }, { target: visible, isIntersecting: true }]);
  assert.deepEqual(calls, ["visible"]);
  stopOffscreen();
  observers[0].callback([{ target: offscreen, isIntersecting: true }]);
  assert.deepEqual(calls, ["visible"]);
  const stopNew = observe(visible, () => calls.push("new"));
  stopVisible(); // Cleanup from the previous effect cannot remove a new subscription.
  assert.equal(observers[1].targets.has(visible), true);
  observers[1].callback([{ target: visible, isIntersecting: true }]);
  assert.deepEqual(calls, ["visible", "new"]);
  stopNew();
  assert.equal(observers[1].targets.size, 0);
});

test("previews have no app cache, limit concurrency, and skip canceled queued entries", async () => {
  const calls = [];
  const jobs = [];
  const load = createFileSearchPreviewLoader((path) => { calls.push(path); return new Promise((resolve, reject) => jobs.push({resolve, reject})); });
  const first = load("a");
  const second = load("b");
  const canceled = load("c", () => true);
  await flush();
  assert.deepEqual(calls, ["a", "b"]);
  jobs[0].reject(new Error("unavailable"));
  jobs[1].resolve("preview-b");
  assert.deepEqual(await Promise.all([first, second, canceled]), [null, "preview-b", null]);
  const again = load("b");
  await flush();
  assert.deepEqual(calls, ["a", "b", "b"]);
  jobs[2].resolve("new-b");
  assert.equal(await again, "new-b");
});
