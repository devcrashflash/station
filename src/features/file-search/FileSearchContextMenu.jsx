import { useRef } from "react";
import { ContextMenu } from "radix-ui";
import { Copy, Eye, FolderOpen, Pencil, Trash2 } from "lucide-react";

const itemClass = "relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-xs outline-none focus:bg-accent focus:text-accent-foreground [&_svg]:size-3 data-[disabled]:pointer-events-none data-[disabled]:opacity-50";
export function FileSearchContextMenu({ entry, supported, onAction, children, selectionCount = 1, onSelectionAction, selectionBusy = false, canPreviewSelection = false, onOpenChange }) {
  const skipFocusRestore = useRef(false);
  if (!supported) return children;
  const multiple = selectionCount > 1;
  const label = multiple ? `${selectionCount} selected items` : entry.name;
  return <ContextMenu.Root onOpenChange={onOpenChange}>
    <ContextMenu.Trigger asChild onKeyDown={event => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        event.currentTarget.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: rect.left + 12, clientY: rect.top + 12 }));
      }
    }}>{children}</ContextMenu.Trigger>
    <ContextMenu.Portal>
      <ContextMenu.Content onCloseAutoFocus={event => {
        if (skipFocusRestore.current) {
          event.preventDefault();
          skipFocusRestore.current = false;
          // Start editing after the menu's modal focus trap has been removed.
          requestAnimationFrame(() => onAction("rename", entry.path));
        }
      }} data-slot="file-search-context-menu" className="z-50 min-w-44 rounded-md border bg-popover p-1 text-popover-foreground shadow-md" aria-label={`Actions for ${label}`}>
        <ContextMenu.Label className="max-w-64 truncate px-2 py-1 text-[11px] text-muted-foreground">{label}</ContextMenu.Label>
        {multiple ? <>
          <ContextMenu.Item className={itemClass} disabled={selectionBusy} onSelect={() => onSelectionAction("copy-item")}><Copy />Copy</ContextMenu.Item>
          {canPreviewSelection && <ContextMenu.Item className={itemClass} disabled={selectionBusy} onSelect={() => onSelectionAction("preview")}><Eye />Quick Look</ContextMenu.Item>}
          <ContextMenu.Item className={itemClass} disabled={selectionBusy} onSelect={() => onSelectionAction("copy")}><Copy />Copy full paths</ContextMenu.Item>
        </> : <>
          {!entry.isDirectory && <ContextMenu.Item className={itemClass} onSelect={() => { skipFocusRestore.current = true; }}><Pencil />Rename</ContextMenu.Item>}
          <ContextMenu.Item className={itemClass} onSelect={() => onAction("copy-item", entry.path)}><Copy />Copy</ContextMenu.Item>
          <ContextMenu.Item className={itemClass} onSelect={() => onAction("copy", entry.path)}>Copy full path</ContextMenu.Item>
          <ContextMenu.Item className={itemClass} onSelect={() => onAction("reveal", entry.path)}><FolderOpen />Reveal in Finder</ContextMenu.Item>
        </>}
        <ContextMenu.Separator className="my-1 border-t" />
        <ContextMenu.Item className={`${itemClass} text-destructive focus:text-destructive`} disabled={multiple && selectionBusy} onSelect={() => multiple ? onSelectionAction("trash") : onAction("trash", entry.path)}><Trash2 />Move to Trash</ContextMenu.Item>
      </ContextMenu.Content>
    </ContextMenu.Portal>
  </ContextMenu.Root>;
}
