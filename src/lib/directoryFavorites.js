export const DIRECTORY_FAVORITES_KEY = "dcf-file-search-directory-favorites-v1";
export const DIRECTORY_DRAG_TYPE = "application/x-station-directory";
export function normalizeDirectoryFavorites(paths) {
  return [...new Set(paths.filter(path => typeof path === "string" && path.startsWith("/") && !path.includes("\0")).map(path => path.replace(/\/+$/, "") || "/"))].slice(0, 128);
}
export function readDirectoryFavorites(storage = globalThis.localStorage) {
  try { const saved = JSON.parse(storage?.getItem(DIRECTORY_FAVORITES_KEY) || "[]"); return Array.isArray(saved) ? normalizeDirectoryFavorites(saved) : []; } catch { return []; }
}
export function saveDirectoryFavorites(paths, storage = globalThis.localStorage) {
  const normalized = normalizeDirectoryFavorites(paths);
  storage.setItem(DIRECTORY_FAVORITES_KEY, JSON.stringify(normalized));
  return normalized;
}
export function directoryDropPaths(transfer) {
  const own = transfer.getData(DIRECTORY_DRAG_TYPE);
  if (own) return normalizeDirectoryFavorites([own]);
  const paths = [...(transfer.files || [])].map(file => file.path).filter(Boolean);
  for (const value of (transfer.getData("text/uri-list") || transfer.getData("text/plain") || "").split(/\r?\n/)) {
    if (value.startsWith("#")) continue;
    if (value.startsWith("/")) paths.push(value);
    else {
      try { const url = new URL(value); if (url.protocol === "file:" && (!url.hostname || url.hostname === "localhost")) paths.push(decodeURIComponent(url.pathname)); } catch { /* Ignore non-file drops. */ }
    }
  }
  return normalizeDirectoryFavorites(paths);
}
// Wry's macOS drop coordinates are Cocoa logical points, despite the event's
// PhysicalPosition type. Its Y origin also includes the child webview's bottom
// inset (the workspace tab bar). Other platforms supply physical pixels.
export function directoryFavoriteDropPoint(position, { platform = "", scale = 1, windowHeight = 0, viewportHeight = 0 } = {}) {
  if (!position || !Number.isFinite(position.x) || !Number.isFinite(position.y) || !Number.isFinite(scale) || scale <= 0) return null;
  if (/mac/i.test(platform)) return { x: position.x, y: position.y + Math.max(0, windowHeight - viewportHeight) };
  return { x: position.x / scale, y: position.y / scale };
}

export function isDirectoryFavoriteDrop(position, rect, scale = 1) {
  if (!position || !rect || !Number.isFinite(scale) || scale <= 0) return false;
  const x = position.x / scale, y = position.y / scale;
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
}
