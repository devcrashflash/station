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
  const valid = (key) => {
    const item = cache.get(key);
    return item && now() - item.at < FILE_ICON_CACHE_MS ? item.source : undefined;
  };
  return {
    peek(entry) { return valid(entryKey(entry)); },
    async prime(entries = []) {
      const missing = new Map();
      const waiting = new Set();
      for (const entry of entries) {
        const key = entryKey(entry);
        if (valid(key)) continue;
        if (pending.has(key)) waiting.add(pending.get(key));
        else if (!missing.has(key)) missing.set(key, entry.path);
      }
      const requests = [...missing];
      for (let offset = 0; offset < requests.length; offset += 32) {
        const batch = requests.slice(offset, offset + 32);
        const task = Promise.resolve().then(() => loadIcons(batch.map(([, path]) => path))).then(async (result) => {
          const icons = result?.icons || {};
          const keys = result?.keys || {};
          for (const [requested, path] of batch) {
            const actual = keys[path] || requested;
            const source = icons[actual];
            if (!source) continue;
            try { await decode(source); } catch { continue; }
            const record = { source, at: now() };
            cache.set(actual, record);
            cache.set(requested, record);
            while (cache.size > 512) cache.delete(cache.keys().next().value);
          }
        }).catch(() => {}).finally(() => { for (const [key] of batch) if (pending.get(key) === task) pending.delete(key); });
        for (const [key] of batch) pending.set(key, task);
        waiting.add(task);
      }
      await Promise.all(waiting);
    },
  };
}

export const fileSearchIcons = createFileSearchIconStore({
  loadIcons: (paths) => globalThis.window?.__TAURI_INTERNALS__
    ? invoke("file_search_icons", { paths }) : Promise.resolve({ icons: {}, keys: {} }),
});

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
