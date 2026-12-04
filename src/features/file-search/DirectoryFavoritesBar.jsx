import { useEffect, useRef, useState } from "react";
import { Folder, FolderPlus, Home } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { directoryDropPaths, isDirectoryFavoriteDrop } from "@/lib/directoryFavorites";
import { useDirectoryFavorites } from "./useDirectoryFavorites";

export function DirectoryFavoritesBar({ home, currentPath, supported, disabled, onNavigate, onNotice }) {
  const favorites = useDirectoryFavorites(supported);
  const [dragging, setDragging] = useState(false);
  const bar = useRef(null);
  const handlers = useRef(null);
  async function add(paths) {
    try {
      if (!paths.length) throw new Error("Drop a directory from Finder or the directory navigator here.");
      await favorites.add(paths);
    } catch (error) { onNotice(error?.message || String(error)); }
  }
  handlers.current = { add, onNotice };
  useEffect(() => {
    if (!supported) return;
    let disposed = false, unlisten;
    let enteredPaths = [];
    import("@tauri-apps/api/webview").then(({ getCurrentWebview }) => getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (disposed) return;
      if (payload.type === "leave") { setDragging(false); enteredPaths = []; return; }
      if (payload.type === "enter") enteredPaths = payload.paths || [];
      const inside = isDirectoryFavoriteDrop(payload.position, bar.current?.getBoundingClientRect(), window.devicePixelRatio || 1);
      setDragging(inside && payload.type !== "drop");
      if (payload.type === "drop") {
        const paths = payload.paths?.length ? payload.paths : enteredPaths;
        if (inside && paths.length) void handlers.current.add(paths);
        enteredPaths = [];
      }
    })).then(cleanup => { if (disposed) cleanup(); else unlisten = cleanup; }).catch(() => { /* HTML drops remain available in preview. */ });
    return () => { disposed = true; unlisten?.(); };
  }, [supported]);
  return <div ref={bar} role="group" aria-label="Favorite directories" className={`flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-1.5 rounded px-1 ${dragging ? "bg-accent ring-1 ring-ring" : ""}`} onDragOver={event => {
    if (!supported) return;
    event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setDragging(true);
  }} onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget)) setDragging(false); }} onDrop={event => {
    event.preventDefault(); event.stopPropagation(); setDragging(false);
    if (supported) void add(directoryDropPaths(event.dataTransfer));
  }}>
    <Button size="xs" variant="ghost" disabled={!supported || disabled} onClick={() => onNavigate(home)}><Home />Home</Button>
    <Button size="xs" variant="ghost" disabled={!supported || disabled} onClick={() => onNavigate("/")}>Mac</Button>
    {favorites.entries.map(favorite => <Button key={favorite.path} size="xs" variant={favorite.path === currentPath ? "secondary" : "ghost"} className="max-w-40" title={favorite.path} disabled={!supported || disabled} onClick={() => onNavigate(favorite.path)}>
        <Folder aria-hidden="true" /><span className="truncate">{favorite.name}</span>
      </Button>)}
    <Button variant="ghost" size="icon-xs" aria-label="Add directory shortcut" title="Add directory shortcut" disabled={!supported} onClick={async () => { try { const path = await api.chooseDirectory(); if (path) await add([path]); } catch (error) { onNotice(error.message); } }}><FolderPlus /></Button>
    <span className="min-w-20 flex-1 py-1 text-[10px] text-muted-foreground">{dragging ? "Drop to add shortcut" : "Drop folders here"}</span>
    {favorites.error && <span className="text-[10px] text-destructive" role="alert">{favorites.error}</span>}
  </div>;
}
