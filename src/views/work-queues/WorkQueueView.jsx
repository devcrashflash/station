import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { ClipboardList, ExternalLink, GitPullRequest, Plus, RefreshCw, Search, Settings } from "lucide-react";

import { EmptyState } from "@/components/common/EmptyState";
import { SegmentedTabs } from "@/components/common/SegmentedTabs";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { api } from "@/lib/api";
import { providerLabels } from "@/lib/domain";
import { isPrimarySearchShortcut, shortcutModifier } from "@/lib/keyboardShortcut";
import { ASSIGNMENT_PROVIDERS, REVIEW_PROVIDERS, buildTaskRows, buildReviewRows, filterQueueRows } from "@/lib/workQueues";
import { QueueSourceSettingsDialog } from "./QueueSourceSettingsDialog";

function providerItems(results, providers) {
  return providers.flatMap((provider) => results[provider]?.items || []);
}

const allSourcesTab = { id: "all", label: "All" };
const reviewProviderTabs = REVIEW_PROVIDERS.map((id) => ({ id, label: providerLabels[id] }));
const reviewTabs = [allSourcesTab, ...reviewProviderTabs];
const taskTabs = [
  allSourcesTab,
  { id: "station", label: "Station" },
  ...ASSIGNMENT_PROVIDERS.map((id) => ({ id, label: providerLabels[id] })),
  ...reviewProviderTabs,
];

export function WorkQueueView({
  queue,
  projects,
  providerResults,
  onLoadProvider,
  onOpenTask,
  onImportItem,
}) {
  const isReviews = queue === "reviews";
  const providers = isReviews ? REVIEW_PROVIDERS : ASSIGNMENT_PROVIDERS;
  const [tasks, setTasks] = useState([]);
  const [taskState, setTaskState] = useState({ loaded: false, error: "" });
  const taskLoad = useRef(null);
  const [source, setSource] = useState("all");
  const [query, setQuery] = useState("");
  const [settingsProvider, setSettingsProvider] = useState(null);
  const searchRef = useRef(null);
  const label = isReviews ? "reviews" : "tasks";

  const loadTasks = useCallback(() => {
    if (taskLoad.current) return taskLoad.current;
    const promise = api.listTasks({ projectId: null })
      .then((result) => {
        setTasks(result);
        setTaskState({ loaded: true, error: "" });
      })
      .catch((error) => setTaskState({ loaded: true, error: error?.message || String(error) }))
      .finally(() => { taskLoad.current = null; });
    taskLoad.current = promise;
    return promise;
  }, []);

  useEffect(() => {
    if (!isReviews) loadTasks();
  }, [isReviews, loadTasks]);

  useEffect(() => {
    function focusSearch(event) {
      if (!isPrimarySearchShortcut(event) || document.querySelector("[role='dialog']")) return;
      event.preventDefault();
      searchRef.current?.focus();
    }
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, []);

  const rows = useMemo(() => {
    const requests = providerItems(providerResults, REVIEW_PROVIDERS);
    return isReviews
      ? buildReviewRows(requests, projects)
      : buildTaskRows(tasks, providerItems(providerResults, ASSIGNMENT_PROVIDERS), requests, projects);
  }, [isReviews, projects, providerResults, tasks]);
  const visibleRows = filterQueueRows(rows, source, query);
  const emptyLabel = isReviews ? "No review requests" : "No open tasks or assignments";
  const emptyText = source === "all" ? `${emptyLabel}.` : `${emptyLabel} for ${providerLabels[source] || "Station"}.`;
  const warnings = providers.flatMap((provider) => providerResults[provider]?.warnings || []);
  const isRefreshing = providers.some((provider) => !providerResults[provider] || providerResults[provider].busy)
    || (!isReviews && !taskState.loaded);

  function refresh() {
    for (const provider of providers) onLoadProvider(provider, true);
    if (!isReviews) {
      loadTasks();
      for (const provider of REVIEW_PROVIDERS) onLoadProvider(provider, false);
    }
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6 [scrollbar-gutter:stable]">
      <section className="mx-auto flex max-w-4xl flex-col gap-3">
        <SegmentedTabs
          tabs={isReviews ? reviewTabs : taskTabs}
          value={source}
          onValueChange={setSource}
          ariaLabel={isReviews ? "Review providers" : "Task sources"}
        />
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              className="pl-9 pr-16"
              type="search"
              placeholder={`Search ${label}`}
              aria-label={`Search ${label}`}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <Kbd className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2">{shortcutModifier()} F</Kbd>
          </div>
          <Button type="button" variant="outline" size="icon" aria-label={`Refresh ${label}`} title={`Refresh ${label}`} disabled={isRefreshing} onClick={refresh}>
            <RefreshCw className={isRefreshing ? "animate-spin" : undefined} />
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="icon" aria-label={`Configure ${label} sources`} title={`Configure ${label} sources`}>
                <Settings />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {providers.map((provider) => (
                <DropdownMenuItem key={provider} onSelect={() => setSettingsProvider(provider)}>
                  {providerLabels[provider]} sources
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {warnings.map((warning) => (
          <p key={`${warning.provider}:${warning.connectionId || warning.connectionName}:${warning.message}`} className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="status">
            {warning.connectionName}: {warning.message}
          </p>
        ))}
        {taskState.error && (
          <p className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="status">
            Could not load Station tasks. {taskState.error}
          </p>
        )}
        {visibleRows.length ? (
          <ul className="flex flex-col gap-2">
            {visibleRows.map((row) => (
              <QueueRow key={row.key} row={row} isReviews={isReviews} onOpenTask={onOpenTask} onImportItem={onImportItem} />
            ))}
          </ul>
        ) : (
          <EmptyState text={isRefreshing ? "Loading…" : query.trim() ? "No items match your search." : emptyText} />
        )}
      </section>

      {settingsProvider && (
        <QueueSourceSettingsDialog
          provider={settingsProvider}
          onClose={() => setSettingsProvider(null)}
          onSaved={(provider) => onLoadProvider(provider, true)}
        />
      )}
    </div>
  );
}

function QueueRow({ row, isReviews, onOpenTask, onImportItem }) {
  const { task, item, title, detail, url } = row;
  const Icon = isReviews ? GitPullRequest : ClipboardList;
  const content = (
    <>
      <span className="block truncate text-sm font-medium">{title}</span>
      <span className="mt-1 block truncate text-xs text-muted-foreground">{detail}</span>
    </>
  );

  return (
    <li className="flex min-w-0 flex-wrap items-center gap-3 rounded-md border bg-card p-3 sm:flex-nowrap">
      <span className="grid size-9 shrink-0 place-items-center rounded-md bg-muted/50">
        <Icon className="size-4 text-muted-foreground" />
      </span>
      {task ? (
        <button type="button" className="min-w-0 flex-1 rounded-sm text-left hover:underline" onClick={() => onOpenTask(task)}>
          {content}
        </button>
      ) : (
        <span className="min-w-0 flex-1">{content}</span>
      )}
      {url && (
        <div className="ml-12 flex shrink-0 items-center gap-2 sm:ml-0">
          {!task && (
            <Button type="button" size="sm" onClick={() => onImportItem(item, url)}>
              <Plus />
              Create task
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            title={`Open in ${providerLabels[item.provider]}`}
            aria-label={`Open ${title} in ${providerLabels[item.provider]}`}
            onClick={() => openProviderItem(url)}
          >
            <ExternalLink />
          </Button>
        </div>
      )}
    </li>
  );
}

async function openProviderItem(url) {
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
