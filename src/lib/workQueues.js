import { dashboardTaskProjectName } from "./dashboardTasks.js";
import { providerLabels } from "./domain.js";
import { parseSmartInput } from "./smartInputParser.js";
import { reviewRequestInput, reviewRequestSubtitle } from "./smartInboxReviewRequests.js";
import { isTaskDone } from "./taskStatus.js";

export const ASSIGNMENT_PROVIDERS = ["jira", "trello"];
export const REVIEW_PROVIDERS = ["github", "gitlab"];

function timestamp(value) {
  return Number.isFinite(value) ? value : Date.parse(value) || 0;
}

function newestFirst(left, right) {
  return right.sortAt - left.sortAt || left.title.localeCompare(right.title);
}

function providerIdentity(provider, externalId) {
  return provider && externalId ? `${provider}:${externalId}` : null;
}

function taskIdentity(task) {
  if (!task.sourceProvider || !task.sourceUrl) return null;
  const parsed = parseSmartInput(task.sourceUrl);
  return providerIdentity(parsed.provider, parsed.externalId);
}

function providerRow(item, task, projects, sortAt) {
  const { title } = item;
  const source = providerLabels[item.provider];
  const project = task ? dashboardTaskProjectName(task, projects) : "";
  const context = reviewRequestSubtitle(item);

  return {
    key: `${item.provider}:${item.externalId || item.url}`,
    source: item.provider,
    title,
    detail: [source, project, context].filter(Boolean).join(" · "),
    searchText: [title, source, project, context, item.author, task?.title].join(" "),
    url: reviewRequestInput(item),
    item,
    task,
    sortAt: timestamp(sortAt),
  };
}

export function buildTaskRows(tasks, assignments, reviewRequests, projects) {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const byIdentity = new Map();
  for (const task of tasks) {
    const identity = taskIdentity(task);
    if (identity && !byIdentity.has(identity)) byIdentity.set(identity, task);
  }

  const representedIds = new Set();
  const representedIdentities = new Set();
  for (const item of [...assignments, ...reviewRequests]) {
    if (item.linkedTask?.id) representedIds.add(item.linkedTask.id);
    const identity = providerIdentity(item.provider, item.externalId);
    if (identity) representedIdentities.add(identity);
  }

  const assignmentRows = assignments.map((item) => {
    const task = byId.get(item.linkedTask?.id)
      || byIdentity.get(providerIdentity(item.provider, item.externalId))
      || item.linkedTask;
    return providerRow(item, task, projects, item.sortAt ?? item.updatedAt ?? item.createdAt);
  });

  const taskRows = tasks
    .filter((task) => (
      !isTaskDone(task)
      && !representedIds.has(task.id)
      && !representedIdentities.has(taskIdentity(task))
    ))
    .map((task) => {
      const providerLabel = providerLabels[task.sourceProvider];
      const detail = `${providerLabel || "Station"} · ${dashboardTaskProjectName(task, projects)}`;
      return {
        key: `task:${task.id}`,
        source: providerLabel ? task.sourceProvider : "station",
        title: task.title,
        detail,
        searchText: `${task.title} ${detail}`,
        task,
        sortAt: timestamp(task.updatedAt ?? task.createdAt),
      };
    });

  return [...taskRows, ...assignmentRows].sort(newestFirst);
}

export function buildReviewRows(requests, projects) {
  return requests.map((item) => providerRow(
    item,
    item.linkedTask,
    projects,
    item.reviewRequestedAt ?? item.updatedAt ?? item.sortAt ?? item.createdAt,
  )).sort(newestFirst);
}

export function buildAuthoredRows(requests, projects) {
  return requests.map((item) => providerRow(
    item,
    item.linkedTask,
    projects,
    item.updatedAt ?? item.createdAt,
  )).sort(newestFirst);
}

function reviewCreator(row) {
  const name = row.item?.author?.trim();
  if (!name) return null;
  return {
    key: JSON.stringify([row.source, name.toLowerCase()]),
    name,
    provider: row.source,
  };
}

export function matchingReviewCreators(rows) {
  const creators = new Map();
  for (const row of rows) {
    const creator = reviewCreator(row);
    if (creator && !creators.has(creator.key)) creators.set(creator.key, creator);
  }
  return [...creators.values()].sort((a, b) => a.name.localeCompare(b.name) || a.provider.localeCompare(b.provider));
}

export function filterReviewCreators(rows, selectedKeys) {
  if (!selectedKeys.length) return rows;
  return rows.filter((row) => selectedKeys.includes(reviewCreator(row)?.key));
}

export function queueSourceKey({ provider, connectionId, sourceId }) {
  return JSON.stringify([provider, connectionId, sourceId]);
}

function urlHost(url) {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

function repoMatchKey(provider, host, path) {
  const repoPath = provider === "github" ? path.toLowerCase() : path;
  return `repo:${JSON.stringify([provider, host, repoPath])}`;
}

function rowSourceMatchKey(row) {
  if (row.item) return `item:${queueSourceKey(row.item)}`;

  const taskUrl = row.task?.sourceUrl;
  if (!taskUrl || !REVIEW_PROVIDERS.includes(row.source)) return null;
  const { repoUrl } = parseSmartInput(taskUrl);
  if (!repoUrl) return null;
  const { host, pathname } = new URL(repoUrl);
  return repoMatchKey(row.source, host, pathname.slice(1));
}

function sourceMatchKeys(source, connectionHosts) {
  const itemKey = `item:${queueSourceKey(source)}`;
  const host = connectionHosts.get(source.connectionId);
  return host && REVIEW_PROVIDERS.includes(source.provider)
    ? [itemKey, repoMatchKey(source.provider, host, source.sourceId)]
    : [itemKey];
}

function queueConnectionHosts(connections) {
  return new Map(connections.map(({ id, baseUrl }) => [id, urlHost(baseUrl)]));
}

export function matchingQueueSources(rows, sources, connections) {
  const rowKeys = new Set(rows.map(rowSourceMatchKey));
  const connectionHosts = queueConnectionHosts(connections);
  return sources.filter((source) => (
    source.enabled && sourceMatchKeys(source, connectionHosts).some((key) => rowKeys.has(key))
  ));
}

export function filterQueueRows(rows, source, query, selectedSources = [], connections = []) {
  const search = query.trim().toLocaleLowerCase();
  const connectionHosts = queueConnectionHosts(connections);
  const selectedKeys = new Set(selectedSources.flatMap((entry) => sourceMatchKeys(entry, connectionHosts)));
  return rows.filter((row) => (
    (source === "all" || row.source === source)
    && (!search || row.searchText.toLocaleLowerCase().includes(search))
    && (!selectedKeys.size || selectedKeys.has(rowSourceMatchKey(row)))
  ));
}
