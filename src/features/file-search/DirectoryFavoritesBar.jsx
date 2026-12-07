import { useEffect, useRef, useState } from "react";
import { Folder, FolderPlus, Home } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { directoryDropPaths, directoryFavoriteDropPoint, isDirectoryFavoriteDrop } from "@/lib/directoryFavorites";
import { useDirectoryFavorites } from "./useDirectoryFavorites";

export function DirectoryFavoritesBar({ home, currentPath, supported, disabled, onNavigate, onNotice }) {
  const favorites = useDirectoryFavorites(supported);
  const [dragging, setDragging] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const bar = useRef(null);
  const handlers = useRef(null);
  async function add(paths) {
    try {
      if (!paths.length) throw new Error("Drop a directory from Finder or the directory navigator here.");
      await favorites.add(paths);
    } catch (error) { onNotice(error?.message || String(error)); }
  }
  async function choose() {
    if (!supported || disabled || choosing) return;
    setChoosing(true);
    try { const path = await api.chooseDirectory(); if (path) await add([path]); }
    catch (error) { onNotice(error?.message || String(error)); }
    finally { setChoosing(false); }
  }
  handlers.current = { add, onNotice, disabled };
  useEffect(() => {
    if (!supported) return;
    let disposed = false, unlisten;
    let enteredPaths = [];
    let internalPaths = [];
    function rememberInternalDrag(event) {
      internalPaths = event.dataTransfer ? directoryDropPaths(event.dataTransfer) : [];
    }
    function clearInternalDrag() { internalPaths = []; }
    window.addEventListener("dragstart", rememberInternalDrag);
    window.addEventListener("dragend", clearInternalDrag);
    let geometry = { platform: navigator.platform, scale: window.devicePixelRatio || 1, windowHeight: window.innerHeight };
    let updateGeometry = () => {};
    Promise.all([import("@tauri-apps/api/webview"), import("@tauri-apps/api/window")]).then(async ([{ getCurrentWebview }, { getCurrentWindow }]) => {
      const currentWindow = getCurrentWindow();
      updateGeometry = () => {
        return Promise.all([currentWindow.innerSize(), currentWindow.scaleFactor()]).then(([size, scale]) => {
          geometry = { platform: navigator.platform, scale, windowHeight: size.height / scale };
        });
      };
      await updateGeometry();
      if (disposed) return () => {};
      window.addEventListener("resize", refreshGeometry);
      return getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (disposed) return;
        if (payload.type === "leave") { setDragging(false); enteredPaths = []; return; }
        if (payload.type === "enter") enteredPaths = payload.paths?.length ? payload.paths : internalPaths;
        const point = directoryFavoriteDropPoint(payload.position, { ...geometry, viewportHeight: window.innerHeight });
        const inside = !handlers.current.disabled && isDirectoryFavoriteDrop(point, bar.current?.getBoundingClientRect());
        setDragging(inside && payload.type !== "drop");
        if (payload.type === "drop") {
          const paths = payload.paths?.length ? payload.paths : enteredPaths.length ? enteredPaths : internalPaths;
          if (inside && paths.length) void handlers.current.add(paths);
          enteredPaths = [];
        }
      });
    }).then(cleanup => { if (disposed) cleanup(); else unlisten = cleanup; }).catch(error => {
      if (!disposed) handlers.current.onNotice(`Could not enable folder drops: ${error?.message || String(error)}`);
    });
    function refreshGeometry() { void updateGeometry().catch(() => {}); }
    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("resize", refreshGeometry);
      window.removeEventListener("dragstart", rememberInternalDrag);
      window.removeEventListener("dragend", clearInternalDrag);
    };
  }, [supported]);
  return <div ref={bar} role="group" aria-label="Favorite directories" className={`flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-1.5 rounded px-1 ${dragging ? "bg-accent ring-1 ring-ring" : ""}`} onDragOver={event => {
    if (!supported || disabled) return;
    event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setDragging(true);
  }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false); }} onDrop={event => {
    event.preventDefault(); event.stopPropagation(); setDragging(false);
    if (supported && !disabled) void add(directoryDropPaths(event.dataTransfer));
  }}>
    <Button size="xs" variant="ghost" disabled={!supported || disabled} onClick={() => onNavigate(home)}><Home />Home</Button>
    <Button size="xs" variant="ghost" disabled={!supported || disabled} onClick={() => onNavigate("/")}>Mac</Button>
    {favorites.entries.map(favorite => <Button key={favorite.path} size="xs" variant={favorite.path === currentPath ? "secondary" : "ghost"} className="max-w-40" title={favorite.path} disabled={!supported || disabled} onClick={() => onNavigate(favorite.path)}>
        <Folder aria-hidden="true" /><span className="truncate">{favorite.name}</span>
      </Button>)}
    <Button variant="ghost" size="icon-xs" aria-label="Add directory shortcut" title="Add directory shortcut" disabled={!supported || disabled || choosing} onClick={choose}><FolderPlus /></Button>
    <button type="button" className={`min-w-20 flex-1 rounded border border-dashed px-2 py-1 text-left text-[10px] text-muted-foreground hover:bg-muted/50 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 ${dragging ? "border-ring" : "border-border"}`} disabled={!supported || disabled || choosing} title="Choose a folder, or drop folders here" onClick={choose}>{dragging ? "Drop to add shortcut" : "Drop folders here"}</button>
    {favorites.error && <span className="text-[10px] text-destructive" role="alert">{favorites.error}</span>}
  </div>;
}
