import { openUrl } from "@tauri-apps/plugin-opener";
import { ClipboardList, ExternalLink, Eye, GitPullRequest, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { QueueProjectIcon } from "@/features/projects/QueueProjectIcon";
import { providerLabels } from "@/lib/domain";

export function QueueRow({ row, project, isTaskRow, onOpenTask, onImportItem }) {
  const { task, title, detail, url } = row;
  const Icon = isTaskRow ? ClipboardList : GitPullRequest;
  const content = (
    <>
      <span className="block truncate text-sm font-medium" title={title}>{title}</span>
      <span className="mt-1 block truncate text-xs text-muted-foreground" title={detail}>{detail}</span>
    </>
  );

  return (
    <li className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-3 rounded-md border bg-card p-3 sm:grid-cols-[auto_minmax(0,1fr)_auto]">
      <QueueProjectIcon project={project} fallback={Icon} />
      {task ? (
        <button type="button" className="min-w-0 rounded-sm text-left hover:underline" onClick={() => onOpenTask(task)}>
          {content}
        </button>
      ) : (
        <span className="min-w-0">{content}</span>
      )}
      {(url || task) && (
        <div className="col-start-2 flex flex-wrap items-center justify-end gap-2 sm:col-start-auto">
          <QueueRowActions row={row} onOpenTask={onOpenTask} onImportItem={onImportItem} />
        </div>
      )}
    </li>
  );
}

export function QueueRowActions({ row, onOpenTask, onImportItem }) {
  const { task, item, title, url } = row;

  return (
    <>
      {task ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`View task ${task.title}`}
          onClick={() => onOpenTask(task)}
        >
          <Eye />
          {url ? "View task" : "View"}
        </Button>
      ) : (
        <Button type="button" size="sm" onClick={() => onImportItem(item, url)}>
          <Plus />
          Assign project
        </Button>
      )}
      {url && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          title={`Open in ${providerLabels[item.provider]}`}
          aria-label={`View ${title} in ${providerLabels[item.provider]}`}
          onClick={() => openProviderItem(url)}
        >
          <ExternalLink />
          View
        </Button>
      )}
    </>
  );
}

export async function openProviderItem(url) {
  if (window.__TAURI_INTERNALS__) {
    try {
      await openUrl(url);
      return;
    } catch {
      // Use the webview fallback when the native opener is unavailable.
    }
  }
  window.open(url, "_blank", "noreferrer");
}
