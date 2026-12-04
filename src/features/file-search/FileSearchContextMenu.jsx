import { ContextMenu } from "radix-ui";
import { Copy, FolderOpen, Trash2 } from "lucide-react";

const itemClass = "relative flex cursor-default select-none items-center gap-2 rounded-sm px-2 py-1.5 text-xs outline-none focus:bg-accent focus:text-accent-foreground [&_svg]:size-3";
export function FileSearchContextMenu({ entry, supported, onAction, children }) {
  if (!supported) return children;
  return <ContextMenu.Root>
    <ContextMenu.Trigger asChild tabIndex={0} onKeyDown={event => {
      if (event.key === "ContextMenu" || (event.shiftKey && event.key === "F10")) {
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        event.currentTarget.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2, clientX: rect.left + 12, clientY: rect.top + 12 }));
      }
    }}>{children}</ContextMenu.Trigger>
    <ContextMenu.Portal>
      <ContextMenu.Content className="z-50 min-w-44 rounded-md border bg-popover p-1 text-popover-foreground shadow-md" aria-label={`Actions for ${entry.name}`}>
        <ContextMenu.Label className="max-w-64 truncate px-2 py-1 text-[11px] text-muted-foreground">{entry.name}</ContextMenu.Label>
        <ContextMenu.Item className={itemClass} onSelect={() => onAction("copy-item", entry.path)}><Copy />Copy</ContextMenu.Item>
        <ContextMenu.Item className={itemClass} onSelect={() => onAction("copy", entry.path)}>Copy full path</ContextMenu.Item>
        <ContextMenu.Item className={itemClass} onSelect={() => onAction("reveal", entry.path)}><FolderOpen />Reveal in Finder</ContextMenu.Item>
        <ContextMenu.Separator className="my-1 border-t" />
        <ContextMenu.Item className={`${itemClass} text-destructive focus:text-destructive`} onSelect={() => onAction("trash", entry.path)}><Trash2 />Move to Trash</ContextMenu.Item>
      </ContextMenu.Content>
    </ContextMenu.Portal>
  </ContextMenu.Root>;
}
