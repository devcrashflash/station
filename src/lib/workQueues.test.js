import assert from "node:assert/strict";
import test from "node:test";

import {
  buildTaskRows,
  buildReviewRows,
  filterQueueRows,
  filterReviewCreators,
  matchingQueueSources,
  matchingReviewCreators,
} from "./workQueues.js";

const projects = [{ id: "p1", name: "Launchpad" }];

test("Tasks includes older open tasks and consolidates linked assignments and reviews", () => {
  const jira = { provider: "jira", externalId: "team.atlassian.net:APP-8", title: "Assigned issue" };
  const jiraTask = { id: "jira-task", title: "Imported issue", projectId: "p1", status: "open" };
  const review = { provider: "github", externalId: "org/repo#20", title: "Requested review" };
  const reviewTask = {
    id: "review-task",
    title: "Linked review",
    sourceProvider: "github",
    sourceUrl: "https://github.com/org/repo/pull/20",
  };
  const done = { id: "done", title: "Done", status: "done" };
  const olderTasks = Array.from({ length: 25 }, (_, index) => ({
    id: `task-${index}`, title: `Open task ${index}`, createdAt: index + 1,
  }));

  const rows = buildTaskRows(
    [...olderTasks, jiraTask, reviewTask, done],
    [{ ...jira, linkedTask: jiraTask, sortAt: 50 }],
    [review],
    projects,
  );

  assert.equal(rows.length, 26);
  assert.equal(rows[0].task.id, jiraTask.id);
  assert.match(rows[0].detail, /Jira · Launchpad/);
  assert.equal(rows.at(-1).task.id, "task-0");

  const afterReview = buildTaskRows([reviewTask], [], [], projects);
  assert.equal(afterReview[0].task.id, reviewTask.id);
});

test("Reviews keep linked requests and sort by request date before falling back to updates", () => {
  const linkedTask = { id: "linked", title: "Linked review", projectId: "p1" };
  const github = {
    provider: "github", externalId: "org/repo#20", title: "Original review title",
    reviewRequestedAt: 10, updatedAt: 30, linkedTask,
  };
  const gitlab = { provider: "gitlab", externalId: "org/repo!15", title: "GitLab review", updatedAt: 20 };

  const rows = buildReviewRows([github, gitlab], projects);

  assert.deepEqual(rows.map((row) => row.item.provider), ["gitlab", "github"]);
  assert.equal(rows[1].task.id, linkedTask.id);
  assert.match(rows[1].searchText, /Original review title GitHub Launchpad/);
  assert.deepEqual(filterQueueRows(rows, "gitlab", "review"), [rows[0]]);
  assert.deepEqual(filterQueueRows(rows, "gitlab", "Launchpad"), []);
});

test("Tasks source filters include assignments and linked tasks under the same provider", () => {
  const rows = buildTaskRows([
    { id: "local", title: "Plan the release" },
    { id: "github", title: "Release checklist", sourceProvider: "github" },
    { id: "gitlab", title: "Release notes", sourceProvider: "gitlab" },
    { id: "trello", title: "Review copy", sourceProvider: "trello" },
  ], [
    { provider: "jira", externalId: "APP-1", title: "Release tracker" },
    { provider: "trello", externalId: "card-1", title: "Draft release copy" },
  ], [], projects);

  assert.equal(filterQueueRows(rows, "all", "").length, 6);
  assert.deepEqual(filterQueueRows(rows, "station", "").map((row) => row.task.id), ["local"]);
  assert.deepEqual(filterQueueRows(rows, "github", "").map((row) => row.task.id), ["github"]);
  assert.deepEqual(filterQueueRows(rows, "gitlab", "").map((row) => row.task.id), ["gitlab"]);
  assert.equal(filterQueueRows(rows, "jira", "release").length, 1);
  assert.equal(filterQueueRows(rows, "trello", "").length, 2);
  assert.deepEqual(filterQueueRows(rows, "trello", " RELEASE ").map((row) => row.title), ["Draft release copy"]);
});

test("specific source filters match queue connections and standalone repository URLs", () => {
  const trelloSource = { provider: "trello", connectionId: "trello-a", sourceId: "board-1" };
  const gitlabSource = { provider: "gitlab", connectionId: "gitlab-a", sourceId: "team/app" };
  const rows = buildTaskRows([
    { id: "local", title: "Local task" },
    { id: "matching", title: "Fix build", sourceProvider: "gitlab", sourceUrl: "https://gitlab.example.com/team/app/-/issues/42" },
    { id: "other-host", title: "Update CI", sourceProvider: "gitlab", sourceUrl: "https://gitlab.other.com/team/app/-/issues/24" },
  ], [
    { ...trelloSource, externalId: "card-1", title: "Write summary" },
    { ...trelloSource, connectionId: "trello-b", externalId: "card-2", title: "Review notes" },
  ], [], projects);
  const connections = [{ id: "gitlab-a", baseUrl: "https://gitlab.example.com" }];

  assert.deepEqual(filterQueueRows(rows, "all", "", [trelloSource, gitlabSource], connections).map((row) => row.title), [
    "Fix build", "Write summary",
  ]);
  assert.deepEqual(filterQueueRows(rows, "gitlab", "", [trelloSource, gitlabSource], connections).map((row) => row.task.id), ["matching"]);
  assert.deepEqual(filterQueueRows(rows, "all", "missing", [trelloSource], connections), []);
});

test("the sidebar only offers enabled sources with rows in the current queue and search", () => {
  const github = { provider: "github", connectionId: "github-a", enabled: true };
  const reviewOnly = { ...github, sourceId: "team/review-only", externalId: "team/review-only#1", title: "Review PR" };
  const taskRepo = { ...github, sourceId: "team/tasks" };
  const trello = { provider: "trello", connectionId: "trello-a", sourceId: "board-1", enabled: true };
  const disabled = { ...trello, sourceId: "board-2", enabled: false };
  const connections = [{ id: "github-a", baseUrl: "https://github.com" }];
  const sources = [reviewOnly, taskRepo, trello, disabled];
  const tasks = buildTaskRows(
    [{ id: "task-1", title: "Fix build", sourceProvider: "github", sourceUrl: "https://github.com/team/tasks/issues/42" }],
    [{ ...trello, title: "Write summary" }, { ...disabled, title: "Disabled card" }],
    [reviewOnly],
    projects,
  );

  assert.deepEqual(matchingQueueSources(tasks, sources, connections), [taskRepo, trello]);
  assert.deepEqual(matchingQueueSources(filterQueueRows(tasks, "all", "summary"), sources, connections), [trello]);
  assert.deepEqual(matchingQueueSources(buildReviewRows([reviewOnly], projects), sources, connections), [reviewOnly]);
});

test("review creator options follow provider, repository, and search filters", () => {
  const repo = { provider: "github", connectionId: "gh", sourceId: "team/app" };
  const rows = buildReviewRows([
    { ...repo, externalId: "01", title: "Handle invalid URLs", author: "Avery" },
    { ...repo, externalId: "02", title: "Document URLs", author: "avery" },
    { ...repo, externalId: "03", title: "Polish UI", author: "Maya" },
    { ...repo, sourceId: "team/api", externalId: "04", title: "Update API", author: "Maya" },
    { provider: "gitlab", externalId: "05", title: "Fix styles", author: "Avery" },
    { ...repo, externalId: "06", title: "No author info" },
  ], projects);
  const githubRows = filterQueueRows(rows, "github", "urls", [repo]);
  const creators = matchingReviewCreators(githubRows);

  assert.equal(creators.length, 1);
  assert.equal(creators[0].name.toLowerCase(), "avery");
  assert.equal(matchingReviewCreators(rows).length, 3);
  assert.deepEqual(
    filterReviewCreators(rows, [creators[0].key]).map(({ item }) => item.externalId).sort(),
    ["01", "02"],
  );
  assert.deepEqual(filterReviewCreators(rows, []), rows);
});
