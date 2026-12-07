import { invoke } from "@tauri-apps/api/core";

export const FILE_ICON_CACHE_MS = 24 * 60 * 60 * 1000;

function entryKey(entry) {
  if (entry.iconKey) return entry.iconKey;
  if (entry.isDirectory) return "folder";
  const extension = entry.name?.includes(".") ? entry.name.split(".").at(-1).toLowerCase() : "";
  return extension ? `type:${extension}` : `path:${entry.path}`;
}

async function decodeIcon(source) {
  if (typeof globalThis.Image === "undefined") return;
  const image = new Image();
  image.src = source;
  await image.decode();
}

export function createFileSearchIconStore({ loadIcons, now = Date.now, decode = decodeIcon }) {
  const cache = new Map();
  const pending = new Map();
  const listeners = new Map();
  const queue = [];
  let running = false;
  let scheduled = false;
  const valid = (key) => {
    const item = cache.get(key);
    return item && now() - item.at < FILE_ICON_CACHE_MS ? item.source : undefined;
  };
  const notify = (key) => { for (const listener of listeners.get(key) || []) listener(); };
  async function pump() {
    scheduled = false;
    if (running) return;
    const batch = [];
    while (queue.length && batch.length < 32) {
      const request = queue.shift();
      if ([...request.consumers].every(canceled => canceled())) {
        pending.delete(request.key);
        request.resolve();
      } else batch.push(request);
    }
    if (!batch.length) return;
    running = true;
    try {
      const result = await loadIcons(batch.map(request => request.path));
      for (const { key: requested, path } of batch) {
        const actual = result?.keys?.[path] || requested;
        const source = result?.icons?.[actual];
        if (!source) continue;
        try { await decode(source); } catch { continue; }
        const record = { source, at: now() };
        cache.set(actual, record);
        cache.set(requested, record);
        while (cache.size > 512) cache.delete(cache.keys().next().value);
        notify(requested);
        if (actual !== requested) notify(actual);
      }
    } catch { /* Leave failed icons retryable. */ }
    finally {
      for (const request of batch) {
        pending.delete(request.key);
        request.resolve();
      }
      running = false;
      if (queue.length) schedulePump();
    }
  }
  function schedulePump() {
    if (scheduled || running) return;
    scheduled = true;
    queueMicrotask(pump);
  }
  return {
    peek(entry) { return valid(entryKey(entry)); },
    subscribe(entry, listener) {
      const key = entryKey(entry);
      if (!listeners.has(key)) listeners.set(key, new Set());
      const subscriptions = listeners.get(key);
      subscriptions.add(listener);
      return () => {
        subscriptions.delete(listener);
        if (!subscriptions.size) listeners.delete(key);
      };
    },
    async prime(entries = [], { canceled = () => false } = {}) {
      const waiting = new Set();
      for (const entry of entries) {
        const key = entryKey(entry);
        if (valid(key)) continue;
        let request = pending.get(key);
        if (!request) {
          request = { key, path: entry.path, consumers: new Set() };
          request.promise = new Promise(resolve => { request.resolve = resolve; });
          pending.set(key, request);
          queue.push(request);
        }
        request.consumers.add(canceled);
        waiting.add(request.promise);
      }
      schedulePump();
      await Promise.all(waiting);
    },
  };
}

export const fileSearchIcons = createFileSearchIconStore({
  loadIcons: (paths) => globalThis.window?.__TAURI_INTERNALS__
    ? invoke("file_search_icons", { paths }) : Promise.resolve({ icons: {}, keys: {} }),
});

// One observer serves icons and thumbnails, including very large directory listings.
export function createFileSearchVisibilityObserver(createObserver = callback => new IntersectionObserver(callback, { rootMargin: "100px" })) {
  const targets = new Map();
  let observer;
  return (element, onVisible) => {
    let stopped = false;
    observer ??= createObserver(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) targets.get(entry.target)?.();
      }
    });
    const cleanup = () => {
      if (stopped) return;
      stopped = true;
      targets.delete(element);
      observer?.unobserve(element);
      if (!targets.size) { observer?.disconnect(); observer = undefined; }
    };
    targets.set(element, () => { cleanup(); onVisible(); });
    observer.observe(element);
    return cleanup;
  };
}
const observeVisual = createFileSearchVisibilityObserver();
export function observeFileSearchVisual(element, onVisible) {
  if (typeof IntersectionObserver === "undefined") { onVisible(); return () => {}; }
  return observeVisual(element, onVisible);
}

// Previews never block icons and are deliberately not cached by the app.
export function createFileSearchPreviewLoader(loadThumbnail) {
  const pending = [];
  let active = 0;
  function pump() {
    while (active < 2 && pending.length) {
      const request = pending.shift();
      if (request.canceled()) { request.resolve(null); continue; }
      active += 1;
      Promise.resolve().then(() => loadThumbnail(request.path)).then(request.resolve, () => request.resolve(null))
        .finally(() => { active -= 1; pump(); });
    }
  }
  return (path, canceled = () => false) => new Promise((resolve) => { pending.push({ path, canceled, resolve }); pump(); });
}
