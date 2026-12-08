import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { FileSearchView as Before } from "@benchmark/before-view";
import { fileSearchIcons as beforeIcons } from "@benchmark/before-visuals";
import { FileSearchView as After } from "@/views/files/FileSearchView";
import { fileSearchIcons as afterIcons } from "@/lib/fileSearchVisuals";
import "@/App.css";

const icon = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="blue"/></svg>')}`;
const calls = [], actions = [], callbacks = new Map(), eventListeners = new Map();
let callbackId = 0, entriesByPath = new Map(), failRename = false;
window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
window.__TAURI_INTERNALS__ = {
  metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main-content" } },
  transformCallback(callback) { callbacks.set(++callbackId, callback); return callbackId; },
  unregisterCallback(id) { callbacks.delete(id); },
  async invoke(command, args) {
    actions.push({ command, args });
    if (command === "rename_search_item") {
      if (failRename) throw new Error("A deliberately long rename failure to exercise variable row heights and preserve the editor while scrolling.");
      return `/bench/Downloads/${args.name}`;
    }
    if (command === "file_search_icons") {
      calls.push(args.paths.length);
      const keys = Object.fromEntries(args.paths.map(path => [path, entriesByPath.get(path)?.iconKey]));
      return { keys, icons: Object.fromEntries(Object.values(keys).map(key => [key, icon])) };
    }
    if (command === "file_search_thumbnail") return icon;
    if (command === "describe_search_directories") return [];
    if (command === "plugin:window|inner_size") return { width: innerWidth, height: innerHeight };
    if (command === "plugin:window|scale_factor") return 1;
    if (command === "plugin:event|listen") { eventListeners.set(args.event, args.handler); return 1; }
    return null;
  },
};
const noop = () => {};
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
const paint = async () => { await frame(); await frame(); await frame(); };
const check = (condition, message) => { if (!condition) throw new Error(message); };
const rows = () => [...document.querySelectorAll("[data-file-result]")];
const scroller = () => document.querySelector('[aria-label="File search workspace"]');
const key = async (value, options = {}) => {
  document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true, ...options }));
  await paint();
};
const emit = (event, payload) => callbacks.get(eventListeners.get(event))?.({ event, payload });
let fixture;

window.runBenchmark = async (version, count, warm) => {
  const View = version === "before" ? Before : After;
  const store = version === "before" ? beforeIcons : afterIcons;
  const entries = Array.from({ length: count }, (_, index) => {
    const extension = ["txt", "pdf", "zip", "mp4", "png"][index % 5];
    const name = `file-${String(index).padStart(6, "0")}${index % 7 ? `.${extension}` : ""}`;
    const path = `/bench/Downloads/${name}`;
    return { name, path, isDirectory: false, isHidden: false, iconKey: index % 7 ? `type:${extension}` : `path:${path}`, createdAt: 1700000000000, modifiedAt: 1700000000000 };
  });
  entriesByPath = new Map(entries.map(entry => [entry.path, entry]));
  // Warm the same viewport and destination icons for both versions, without
  // thrashing the bounded cache with thousands of unseen path-specific icons.
  if (warm) await store.prime([...entries.slice(0, 50), ...entries.slice(-50)]);
  calls.length = 0;
  function Harness() {
    const [directory, setDirectory] = useState({ path: "/bench/Downloads", home: "/bench", parent: "/bench", entries });
    const [query, onQueryChange] = useState("");
    const [sortOrder, onSortOrderChange] = useState("auto");
    const [showHidden, onShowHiddenChange] = useState(false);
    fixture.state = { setDirectory, onQueryChange, onSortOrderChange };
    return <View search={{
      query, onQueryChange, sortOrder, onSortOrderChange, showHidden, onShowHiddenChange, directory,
      results: query ? directory.entries.filter(entry => entry.name.includes(query)) : [],
      supported: true, recursive: true, onRecursiveChange: noop, fileTypes: [], onFileTypesChange: noop,
      dateRange: { from: "", to: "", field: "created" }, onDateRangeChange: noop,
      exclusions: [], onSaveExclusions: noop, navigate: noop,
      onRemoveItem: path => setDirectory(current => ({ ...current, entries: current.entries.filter(entry => entry.path !== path) })),
      onRenameItem: (path, replacement) => setDirectory(current => ({ ...current, entries: current.entries.map(entry => entry.path === path ? replacement : entry) })),
      loading: false, directoryLoading: false, searched: false, scannedCount: 0, skippedCount: 0,
    }} onNotice={noop} />;
  }
  fixture = { entries, version, count };
  const container = document.getElementById("root");
  Object.assign(container.style, { height: "100vh", display: "flex", flexDirection: "column" });
  const app = createRoot(container);
  fixture.app = app;
  const started = performance.now();
  flushSync(() => app.render(<Harness />));
  await paint();
  const openMs = performance.now() - started;
  const initialRows = rows().length, initialIconRequests = calls.length, initialIconPaths = calls.reduce((a, b) => a + b, 0);
  rows()[0].click(); await paint();
  const selectedAt = performance.now();
  await key("End");
  const selectionMs = performance.now() - selectedAt;
  check(document.activeElement.getAttribute("aria-label")?.startsWith(entries.at(-1).name), "End did not focus the actual last file");
  check(document.activeElement.getBoundingClientRect().bottom <= scroller().getBoundingClientRect().bottom + 1, "Last file is outside the viewport");
  const scrollFrames = [];
  let maxRows = rows().length;
  for (let step = 0; step < 20; step++) {
    scroller().scrollTop = (scroller().scrollHeight - scroller().clientHeight) * step / 19;
    const start = await frame();
    scrollFrames.push((await frame()) - start);
    maxRows = Math.max(maxRows, rows().length);
  }
  if (version === "after") check(maxRows < 80, `Too many mounted file rows: ${maxRows}`);
  scrollFrames.sort((a, b) => a - b);
  return { version, count, warm, openMs, selectionMs, scrollFrameP95: scrollFrames[Math.ceil(scrollFrames.length * .95) - 1], initialRows, maxRows, initialIconRequests, initialIconPaths };
};

window.checkInteractions = async () => {
  const { count, entries } = fixture;
  await key("Home");
  check(document.activeElement.getAttribute("aria-label")?.startsWith(entries[0].name), "Home did not focus first file");
  await key("End", { shiftKey: true });
  await key("c", { ctrlKey: true });
  check(actions.filter(action => action.command === "copy_search_item").at(-1)?.args.paths.length === count, "Offscreen range selection lost files");
  await key("Home"); await key("a", { ctrlKey: true }); await key("c", { ctrlKey: true });
  check(actions.filter(action => action.command === "copy_search_item").at(-1)?.args.paths.length === count, "Select-all lost unmounted files");
  await key("Home");
  for (let index = 0; index < 45; index++) await key("ArrowDown");
  check(document.activeElement.getAttribute("aria-label")?.startsWith(entries[45].name), "Arrows did not cross virtual windows");
  await key(" ");
  check(actions.some(action => action.command === "preview_search_file"), "Quick Look did not open");
  emit("file-preview-selection", entries.at(-1).path); await paint();
  check(rows().some(row => row.getAttribute("aria-current") === "true" && row.textContent.includes(entries.at(-1).name)), "Quick Look could not mount an offscreen selection");
  emit("file-preview-closed"); await paint();
  check(document.activeElement.getAttribute("aria-label")?.startsWith(entries.at(-1).name), "Quick Look did not restore focus");
  // Focused rows remain mounted when manually scrolled far away.
  const focused = document.activeElement;
  scroller().scrollTop = 0; await paint();
  check(focused.isConnected && document.activeElement === focused, "Scrolling unmounted the focused row");
  await key("Home"); await key("F2");
  const rename = document.querySelector('input[aria-label^="Rename "]');
  check(rename, "Rename editor missing");
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setter.call(rename, "renamed.txt"); rename.dispatchEvent(new Event("input", { bubbles: true })); await paint();
  failRename = true; await key("Enter");
  check(document.getElementById("file-rename-error"), "Rename error missing");
  scroller().scrollTop = scroller().scrollHeight; await paint();
  check(rename.isConnected && document.activeElement === rename, "Scrolling unmounted rename editor");
  const visibleAnchor = () => {
    const toolbar = Number.parseFloat(scroller().style.getPropertyValue("--file-search-toolbar-height")) || 0;
    const row = rows().find(row => row.getBoundingClientRect().top >= scroller().getBoundingClientRect().top + toolbar + 48);
    return row && { path: row.dataset.filePath, top: row.getBoundingClientRect().top };
  };
  const anchor = visibleAnchor();
  const error = document.getElementById("file-rename-error");
  error.style.height = "300px"; await paint();
  const moved = visibleAnchor();
  check(anchor && moved && anchor.path === moved.path && Math.abs(anchor.top - moved.top) < 2, `A resized offscreen row moved the visible scroll anchor: ${JSON.stringify({ anchor, moved, scrollTop: scroller().scrollTop })}`);
  error.style.height = ""; await paint();
  failRename = false; await key("Enter");
  check(rows().some(row => row.textContent.includes("renamed.txt")), "Rename did not reveal the reordered file");
  const row = rows().find(row => row.getAttribute("aria-current") === "true");
  row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1, pointerType: "mouse", isPrimary: true, button: 0, buttons: 1, clientX: 10, clientY: 10 }));
  window.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, pointerType: "mouse", isPrimary: true, buttons: 1, clientX: 30, clientY: 30 })); await paint();
  check(actions.some(action => action.command === "drag_search_file"), "Drag did not reach native IPC");
  emit("file-search-drag-ended");
  row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, button: 2, clientX: 20, clientY: 20 })); await paint();
  scroller().scrollTop = 0; await paint();
  check(row.isConnected && document.querySelector('[data-slot="file-search-context-menu"]'), "Scrolling lost open context menu");
  await key("Escape");
  check(document.activeElement === row, "Closing the context menu did not restore the offscreen row's focus");
  const divider = document.querySelector('[data-slot="file-search-directory-divider"] button');
  divider.click(); await paint(); check(rows().length === 0, "Collapsed rows remain mounted");
  divider.click(); await paint(); check(rows().length > 0 && rows().length < 80, "Expansion failed to virtualize");
  fixture.state.onQueryChange("no-match-for-this-query"); await paint(); check(rows().length === 0, "Filtering did not remove rows");
  fixture.state.onQueryChange(""); await paint();
  fixture.state.onSortOrderChange("name-desc"); await paint();
  scroller().scrollTop = 0; await paint();
  check(rows().some(row => row.textContent.includes("renamed.txt")), "Sort order was lost");
  const grouped = entries.slice(0, 180).map((entry, index) => ({ ...entry, path: `/bench/Downloads/group-${Math.floor(index / 60)}/${entry.name}` }));
  fixture.state.onSortOrderChange("auto");
  fixture.state.setDirectory(current => ({ ...current, entries: grouped })); await paint();
  const headers = [...document.querySelectorAll('[data-slot="file-search-directory-divider"]')];
  check(headers.length === 3, "Directory groups were lost");
  const groupTop = headers[1].parentElement.getBoundingClientRect().top - scroller().getBoundingClientRect().top + scroller().scrollTop;
  scroller().scrollTop = groupTop + 500; await paint();
  const stickyTop = scroller().getBoundingClientRect().top + Number.parseFloat(scroller().style.getPropertyValue("--file-search-toolbar-height"));
  check(Math.abs(headers[1].getBoundingClientRect().top - stickyTop) < 2, "Group divider lost sticky positioning");
  headers[1].querySelector("button").click(); await paint();
  check(!rows().some(row => row.dataset.filePath.includes("group-1")), "Collapsing a scrolled group kept rows mounted");
  headers[1].querySelector("button").click(); await paint();
  check(rows().length < 80, "Grouped results exceeded the render window");
  return "Passed offscreen navigation, range selection, select-all, Quick Look, focused rows, rename errors, scroll anchoring, drag, context menus, collapse, filtering, sorting and sticky groups";
};
window.benchmarkReady = true;
