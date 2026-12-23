import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshCw, Search, Settings } from "lucide-react";

import { EmptyState } from "@/components/common/EmptyState";
import { SegmentedTabs } from "@/components/common/SegmentedTabs";
import { SidebarLayout } from "@/components/common/SidebarLayout";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { api } from "@/lib/api";
import { useQueueProjects } from "@/features/projects/useQueueProjects";
import { providerLabels } from "@/lib/domain";
import { isPrimarySearchShortcut, shortcutModifier } from "@/lib/keyboardShortcut";
import {
  ASSIGNMENT_PROVIDERS,
  REVIEW_PROVIDERS,
  buildAuthoredRows,
  buildReviewRows,
  buildTaskRows,
  filterQueueRows,
  filterReviewCreators,
  matchingQueueSources,
  matchingReviewCreators,
  queueSourceKey,
} from "@/lib/workQueues";
import { QueueRow } from "./QueueRow";
import { QueueSourceFilters } from "./QueueSourceFilters";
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
  connections,
  providerResults,
  onLoadProvider,
  onOpenTask,
  onImportItem,
}) {
  const isTasks = queue === "tasks";
  const isWork = queue === "work";
  const isReviews = queue === "reviews";
  const providers = isTasks ? ASSIGNMENT_PROVIDERS : REVIEW_PROVIDERS;
  const [tasks, setTasks] = useState([]);
  const [taskState, setTaskState] = useState({ loaded: false, error: "" });
  const taskLoad = useRef(null);
  const [source, setSource] = useState("all");
  const [selectedSourceKeys, setSelectedSourceKeys] = useState([]);
  const [selectedCreatorKeys, setSelectedCreatorKeys] = useState([]);
  const [query, setQuery] = useState("");
  const [settingsProvider, setSettingsProvider] = useState(null);
  const [projectRefreshKey, setProjectRefreshKey] = useState(0);
  const searchRef = useRef(null);
  const label = queue;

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
    if (isTasks) loadTasks();
  }, [isTasks, loadTasks]);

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
    if (isTasks) return buildTaskRows(tasks, providerItems(providerResults, ASSIGNMENT_PROVIDERS), requests, projects);
    return isWork ? buildAuthoredRows(requests, projects) : buildReviewRows(requests, projects);
  }, [isTasks, isWork, projects, providerResults, tasks]);
  const projectForEntry = useQueueProjects(projects, rows, projectRefreshKey);
  const counts = new Map([["all", rows.length]]);
  for (const row of rows) counts.set(row.source, (counts.get(row.source) || 0) + 1);
  const tabs = (isTasks ? taskTabs : reviewTabs).map((tab) => ({ ...tab, count: counts.get(tab.id) || 0 }));
  const tabRows = useMemo(() => filterQueueRows(rows, source, query), [rows, source, query]);
  const filterGroups = useMemo(() => {
    const filterProviders = isTasks ? [...ASSIGNMENT_PROVIDERS, ...REVIEW_PROVIDERS] : REVIEW_PROVIDERS;
    const sources = matchingQueueSources(
      tabRows,
      filterProviders.flatMap((provider) => providerResults[provider]?.sources || []),
      connections,
    );
    return filterProviders.filter((provider) => source === "all" || source === provider)
      .map((provider) => ({
        provider,
        sources: sources.filter((entry) => entry.provider === provider),
        error: providerResults[provider]?.sourceError,
        loading: !providerResults[provider]?.sources && !providerResults[provider]?.sourceError,
      }));
  }, [connections, isTasks, providerResults, source, tabRows]);
  const availableKeys = useMemo(
    () => new Set(filterGroups.flatMap((group) => group.sources.map(queueSourceKey))),
    [filterGroups],
  );

  useEffect(() => {
    setSelectedSourceKeys((current) => {
      const available = current.filter((key) => availableKeys.has(key));
      return available.length === current.length ? current : available;
    });
  }, [availableKeys]);

  const selectedSources = useMemo(() => filterGroups.flatMap((group) => group.sources)
    .filter((entry) => selectedSourceKeys.includes(queueSourceKey(entry))), [filterGroups, selectedSourceKeys]);
  const sourceRows = useMemo(
    () => filterQueueRows(tabRows, "all", "", selectedSources, connections),
    [connections, selectedSources, tabRows],
  );
  const creators = useMemo(() => isReviews ? matchingReviewCreators(sourceRows) : [], [isReviews, sourceRows]);
  const activeCreatorKeys = selectedCreatorKeys.filter((key) => creators.some((creator) => creator.key === key));

  useEffect(() => {
    setSelectedCreatorKeys((current) => {
      const available = current.filter((key) => creators.some((creator) => creator.key === key));
      return available.length === current.length ? current : available;
    });
  }, [creators]);

  const visibleRows = filterReviewCreators(sourceRows, activeCreatorKeys);
  const creatorSources = activeCreatorKeys.length
    ? new Set(matchingQueueSources(
      filterReviewCreators(tabRows, activeCreatorKeys),
      filterGroups.flatMap((group) => group.sources),
      connections,
    ).map(queueSourceKey))
    : null;
  const visibleGroups = creatorSources ? filterGroups.map((group) => ({
    ...group,
    sources: group.sources.filter((entry) => creatorSources.has(queueSourceKey(entry))),
  })) : filterGroups;
  const hasFilters = selectedSources.length > 0 || activeCreatorKeys.length > 0;
  const emptyLabel = isTasks ? "No open tasks or assignments" : isWork ? "No open pull or merge requests you authored" : "No review requests";
  const emptyText = source === "all" ? `${emptyLabel}.` : `${emptyLabel} for ${providerLabels[source] || "Station"}.`;
  const noMatches = hasFilters ? "No items match your filters." : "No items match your search.";
  const warnings = providers.flatMap((provider) => providerResults[provider]?.warnings || []);
  const isRefreshing = providers.some((provider) => !providerResults[provider] || providerResults[provider].busy)
    || (isTasks && !taskState.loaded);

  function selectTab(nextSource) {
    if (source === nextSource) return;
    setSource(nextSource);
    clearFilters();
  }

  function clearFilters() {
    setSelectedSourceKeys([]);
    setSelectedCreatorKeys([]);
  }

  function toggleSource(key, selected) {
    setSelectedSourceKeys((current) => selected ? [...current, key] : current.filter((entry) => entry !== key));
  }

  function toggleCreator(key, selected) {
    setSelectedCreatorKeys(selected ? [...activeCreatorKeys, key] : activeCreatorKeys.filter((entry) => entry !== key));
  }

  function refresh() {
    setProjectRefreshKey((key) => key + 1);
    for (const provider of providers) onLoadProvider(provider, true);
    if (isTasks) {
      loadTasks();
      for (const provider of REVIEW_PROVIDERS) onLoadProvider(provider, false);
    }
  }

  return (
    <>
      <SidebarLayout className="gap-y-3 lg:grid-rows-[auto_1fr]">
        <section className="flex min-w-0 flex-col gap-3" aria-label={`Search and filter ${label}`}>
          <SegmentedTabs
            tabs={tabs}
            value={source}
            onValueChange={selectTab}
            ariaLabel={isTasks ? "Task sources" : isWork ? "Work providers" : "Review providers"}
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
        </section>

        {filterGroups.length > 0 && (
          <QueueSourceFilters
            groups={visibleGroups}
            selectedKeys={selectedSources.map(queueSourceKey)}
            creatorFilter={isReviews ? { options: creators, selectedKeys: activeCreatorKeys, onToggle: toggleCreator } : null}
            hasFilters={hasFilters}
            onToggle={toggleSource}
            onClear={clearFilters}
          />
        )}

        <section className="flex min-w-0 flex-col gap-3 lg:col-start-1 lg:row-start-2" aria-label={isTasks ? "Task list" : isWork ? "Authored requests" : "Review requests"}>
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
                <QueueRow key={row.key} project={projectForEntry(row)} row={row} isTaskRow={isTasks} onOpenTask={onOpenTask} onImportItem={onImportItem} />
              ))}
            </ul>
          ) : (
            <EmptyState text={isRefreshing ? "Loading…" : query.trim() || hasFilters ? noMatches : emptyText} />
          )}
        </section>
      </SidebarLayout>

      {settingsProvider && (
        <QueueSourceSettingsDialog
          provider={settingsProvider}
          onClose={() => setSettingsProvider(null)}
          onSaved={(provider) => onLoadProvider(provider, true)}
        />
      )}
    </>
  );
}
