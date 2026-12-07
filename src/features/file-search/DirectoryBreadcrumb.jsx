import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { directoryBreadcrumbs } from "@/lib/fileSearch";
import { DIRECTORY_DRAG_TYPE } from "@/lib/directoryFavorites";

export function DirectoryBreadcrumb({ path, disabled, onNavigate }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(path || "");
  const input = useRef(null);
  const editButton = useRef(null);
  useEffect(() => { setValue(path || ""); setEditing(false); }, [path]);
  useEffect(() => { if (editing) { input.current?.focus({ preventScroll: true }); input.current?.select(); } }, [editing]);
  if (editing) return <form className="flex h-6 min-w-0 flex-1 items-center" onSubmit={event => {
    event.preventDefault();
    if (!value.trim()) return;
    setEditing(false);
    void onNavigate(value.trim());
  }}>
    <Input ref={input} aria-label="Directory path" className="block h-full px-2 py-0 text-xs md:text-xs" value={value} disabled={disabled} onChange={event => setValue(event.target.value)} onBlur={() => setEditing(false)} onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); setValue(path || ""); setEditing(false); requestAnimationFrame(() => editButton.current?.focus({ preventScroll: true })); }
    }} />
  </form>;
  return <div className="flex h-6 min-w-0 flex-1 items-center">
    <nav className="flex min-w-0 items-center gap-1 overflow-hidden text-[11px] text-muted-foreground" aria-label="Directory breadcrumbs">
      {directoryBreadcrumbs(path).map((part, index, parts) => <span className="inline-flex min-w-0 items-center gap-1" key={part.path}>
        {index > 0 && <span aria-hidden="true">/</span>}
        <button type="button" title={part.path} draggable onDragStart={event => { event.dataTransfer.setData(DIRECTORY_DRAG_TYPE, part.path); event.dataTransfer.effectAllowed = "copy"; }} className="truncate rounded px-0.5 py-0.5 hover:bg-muted focus-visible:outline-ring" disabled={disabled} aria-current={index === parts.length - 1 ? "location" : undefined} onClick={() => onNavigate(part.path)}>{part.name}</button>
      </span>)}
    </nav>
    <button ref={editButton} type="button" className="min-w-8 flex-1 self-stretch rounded hover:bg-muted/50 focus-visible:outline-ring" aria-label="Edit directory path" title="Edit directory path · Enter to navigate, Escape to cancel" disabled={disabled} onClick={() => { setValue(path || ""); setEditing(true); }} />
  </div>;
}
