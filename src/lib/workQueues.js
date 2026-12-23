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

function rowMatchesSource(row, source, connectionHosts) {
  if (row.source !== source.provider) return false;
  if (row.item) return queueSourceKey(row.item) === queueSourceKey(source);

  const taskUrl = row.task?.sourceUrl;
  if (!taskUrl || !REVIEW_PROVIDERS.includes(row.source)) return false;
  const { repoUrl } = parseSmartInput(taskUrl);
  if (!repoUrl || urlHost(repoUrl) !== connectionHosts.get(source.connectionId)) return false;
  const repoPath = new URL(repoUrl).pathname.slice(1);
  return row.source === "github"
    ? repoPath.toLowerCase() === source.sourceId.toLowerCase()
    : repoPath === source.sourceId;
}

export function filterQueueRows(rows, source, query, selectedSources = [], connections = []) {
  const search = query.trim().toLocaleLowerCase();
  const connectionHosts = new Map(connections.map(({ id, baseUrl }) => [id, urlHost(baseUrl)]));
  return rows.filter((row) => (
    (source === "all" || row.source === source)
    && (!search || row.searchText.toLocaleLowerCase().includes(search))
    && (!selectedSources.length || selectedSources.some((selection) => rowMatchesSource(row, selection, connectionHosts)))
  ));
}
