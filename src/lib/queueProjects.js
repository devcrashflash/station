import { parseSmartInput } from "./smartInputParser.js";
import { queueSourceKey } from "./workQueues.js";

export function queueEntryInput(entry) {
  return entry.item?.url || entry.task?.sourceUrl || entry.url || entry.sourceUrl
    || (entry.kind === "file" ? "" : entry.rawText || entry.title || "");
}

function url(value) {
  try { return new URL(value); } catch { return null; }
}

function repoKey(value) {
  const parsed = url(value);
  if (!parsed) return null;
  const path = parsed.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
  return `${parsed.host.toLowerCase()}${path}`.toLowerCase();
}

export function indexTrelloBoardProjects(entries) {
  const projectsByBoard = new Map();
  for (const entry of entries) {
    const item = entry.item;
    const projectId = (entry.task || item?.linkedTask)?.projectId;
    if (item?.provider !== "trello" || !item.sourceId || !projectId) continue;

    const key = queueSourceKey(item);
    if (!projectsByBoard.has(key)) projectsByBoard.set(key, new Set());
    projectsByBoard.get(key).add(projectId);
  }
  return projectsByBoard;
}

export function projectForQueueEntry(entry, projects, resources, trelloTickets = [], trelloBoardProjects) {
  const item = entry.item || entry;
  const task = entry.task || item.linkedTask;
  const assignedId = task?.projectId || entry.projectId;

  const parsed = parseSmartInput(queueEntryInput(entry));
  const sourceUrl = url(parsed.url);
  const ticket = parsed.kind === "trello_card"
    ? trelloTickets.find((candidate) => candidate.externalId === parsed.externalId)
    : null;
  const boardIds = new Set([
    ticket?.boardExternalId,
    parsed.kind === "trello_board" ? parsed.externalId : null,
    item.provider === "trello" ? item.sourceId : null,
    item.provider === "trello" ? item.sourceShortLink : null,
  ].filter(Boolean));
  const jiraKey = sourceUrl?.pathname.match(/\/(?:jira\/)?browse\/([A-Z][A-Z0-9_]*)(?:-\d+)?\/?$/i)?.[1];
  const matches = resources.filter((resource) => {
    if (["github_repo", "gitlab_repo"].includes(resource.kind)) {
      const sourceKey = repoKey(parsed.repoUrl || (parsed.kind === "url" ? parsed.url : ""));
      return sourceKey !== null && repoKey(resource.url) === sourceKey;
    }
    if (resource.kind === "trello_board") {
      const connectedBoardId = parseSmartInput(resource.url || "").externalId;
      return boardIds.has(resource.externalId) || boardIds.has(connectedBoardId);
    }
    if (resource.kind === "jira_project") {
      const resourceUrl = url(resource.url);
      const key = parsed.kind === "jira_project" ? parsed.externalId?.split(":").at(-1) : jiraKey;
      return Boolean(key && sourceUrl && resourceUrl)
        && sourceUrl.host === resourceUrl.host
        && resource.externalId?.toUpperCase() === `${sourceUrl.host}:${key}`.toUpperCase();
    }
    return false;
  });
  const sameConnection = item.connectionId
    ? matches.filter((resource) => resource.connectionId === item.connectionId)
    : [];
  const ids = new Set((sameConnection.length ? sameConnection : matches).map((resource) => resource.projectId));
  if (ids.size === 1) return projects.find((project) => ids.has(project.id)) || null;
  if (ids.has(assignedId)) return projects.find((project) => project.id === assignedId) || null;
  if (ids.size > 1 && item.provider === "trello") {
    const linkedProjects = trelloBoardProjects?.get(queueSourceKey(item));
    if (linkedProjects?.size === 1) {
      const [projectId] = linkedProjects;
      if (ids.has(projectId)) return projects.find((project) => project.id === projectId) || null;
    }
  }
  if (ids.size > 0 || item.provider || parsed.provider || parsed.url) return null;
  return projects.find((project) => project.id === assignedId) || null;
}

export function filterProjectRequests(rows, project, resources) {
  const projectResources = resources.filter((resource) => resource.projectId === project.id);
  return rows.filter((row) => (
    row.task?.projectId === project.id || projectForQueueEntry(row, [project], projectResources)
  ));
}
