import test from "node:test";
import assert from "node:assert/strict";
import { createFileSearchIconStore, createFileSearchPreviewLoader, FILE_ICON_CACHE_MS } from "./fileSearchVisuals.js";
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
