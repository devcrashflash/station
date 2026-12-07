import test from "node:test";
import assert from "node:assert/strict";
import { DIRECTORY_DRAG_TYPE, readDirectoryFavorites, saveDirectoryFavorites, directoryDropPaths, isDirectoryFavoriteDrop } from "./directoryFavorites.js";
test("directory shortcuts persist in order and normalize duplicate paths", () => {
  let value;
  const storage = {getItem: () => value, setItem: (key, saved) => { value = saved; }};
  saveDirectoryFavorites(["/Documents/Photos/", "/Projects", "/Documents/Photos", "relative", "/bad\0path", "/"], storage);
  assert.deepEqual(readDirectoryFavorites(storage), ["/Documents/Photos", "/Projects", "/"]);
  saveDirectoryFavorites([], storage);
  assert.deepEqual(readDirectoryFavorites(storage), []);
  value = "invalid";
  assert.deepEqual(readDirectoryFavorites(storage), []);
});
test("directory drops handle internal drags and local file URLs with literal unusual names", () => {
  const transfer = values => ({files: [], getData: type => values[type] || ""});
  assert.deepEqual(directoryDropPaths(transfer({[DIRECTORY_DRAG_TYPE]: "/Résumé & 100%"})), ["/Résumé & 100%"]);
  assert.deepEqual(directoryDropPaths(transfer({"text/uri-list":"# comment\r\nfile:///Users/demo/R%C3%A9sum%C3%A9%20%26%20100%25\r\nhttps://example.com\r\nfile://remote/unsafe"})), ["/Users/demo/Résumé & 100%"]);
  assert.deepEqual(directoryDropPaths(transfer({"text/plain":"/Documents/Photos"})), ["/Documents/Photos"]);
});
test("native directory drops target only the favorites bar at Retina scale", () => {
  const rect = {left: 100, right: 500, top: 20, bottom: 60};
  assert.equal(isDirectoryFavoriteDrop({x: 400, y: 80}, rect, 2), true);
  assert.equal(isDirectoryFavoriteDrop({x: 400, y: 200}, rect, 2), false);
  assert.equal(isDirectoryFavoriteDrop({x: 1000, y: 80}, rect, 2), false);
  assert.equal(isDirectoryFavoriteDrop(null, rect, 2), false);
  assert.equal(isDirectoryFavoriteDrop({x: 400, y: 80}, rect, 0), false);
});

test("macOS native drop points stay logical and account for the workspace bottom tab bar", async () => {
  const { directoryFavoriteDropPoint: point } = await import("./directoryFavorites.js");
  const rect = { left: 100, right: 500, top: 60, bottom: 100 };
  const mac = { platform: "MacIntel", scale: 2, windowHeight: 900, viewportHeight: 875 };
  assert.deepEqual(point({ x: 200, y: 55 }, mac), { x: 200, y: 80 });
  assert.equal(isDirectoryFavoriteDrop(point({ x: 200, y: 55 }, mac), rect), true);
  assert.equal(isDirectoryFavoriteDrop(point({ x: 200, y: 200 }, mac), rect), false);
  assert.deepEqual(point({ x: 200, y: 80 }, { ...mac, windowHeight: 875 }), { x: 200, y: 80 });
  assert.deepEqual(point({ x: 400, y: 160 }, { platform: "Win32", scale: 2 }), { x: 200, y: 80 });
  assert.equal(point(null, mac), null);
  assert.equal(point({ x: NaN, y: 0 }, mac), null);
});
