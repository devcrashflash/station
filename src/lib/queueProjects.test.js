import assert from "node:assert/strict";
import test from "node:test";
import { filterProjectRequests, indexTrelloBoardProjects, projectForQueueEntry } from "./queueProjects.js";

const projects = [{ id: "app", name: "App", color: "#2563eb" }, { id: "other", name: "Other" }];
const resources = [
  { projectId: "app", provider: "github", kind: "github_repo", url: "https://github.com/acme/app.git" },
  { projectId: "app", provider: "gitlab", kind: "gitlab_repo", url: "https://gitlab.example.com/team/app" },
  { projectId: "app", provider: "trello", kind: "trello_board", externalId: "shortboard", url: "https://trello.com/b/shortboard/app" },
  { projectId: "app", provider: "jira", kind: "jira_project", externalId: "team.atlassian.net:APP", url: "https://team.atlassian.net/projects/APP" },
];

test("connected repositories resolve unassigned reviews, authored work, tasks and captures", () => {
  for (const entry of [
    { item: { url: "https://github.com/Acme/App/pull/42" } },
    { item: { url: "https://gitlab.example.com/team/app/-/merge_requests/12" } },
    { task: { sourceUrl: "https://github.com/acme/app/issues/9" } },
    { kind: "text", rawText: "Please review https://github.com/acme/app/pull/42" },
    { kind: "text", rawText: "https://github.com/acme/app" },
  ]) assert.equal(projectForQueueEntry(entry, projects, resources), projects[0]);
});

test("a connected source determines the icon even when a linked task belongs to another project", () => {
  assert.equal(projectForQueueEntry({ task: { projectId: "other", sourceUrl: "https://github.com/acme/app/issues/9" } }, projects, resources), projects[0]);
  assert.equal(projectForQueueEntry({ item: { linkedTask: { projectId: "other" }, url: "https://github.com/acme/app/pull/9" } }, projects, resources), projects[0]);
  assert.equal(projectForQueueEntry({ task: { projectId: "other" } }, projects, resources), projects[1]);
  assert.equal(projectForQueueEntry({ task: { projectId: "other", sourceUrl: "https://github.com/acme/unconnected/issues/9" } }, projects, resources), null);
});

test("Trello boards and resolved card links use the connected board", () => {
  assert.equal(projectForQueueEntry({ item: { provider: "trello", sourceId: "shortboard" } }, projects, resources), projects[0]);
  assert.equal(projectForQueueEntry({ rawText: "https://trello.com/b/shortboard/app" }, projects, resources), projects[0]);
  const card = { rawText: "https://trello.com/c/cardid/task" };
  assert.equal(projectForQueueEntry(card, projects, resources), null);
  assert.equal(projectForQueueEntry(card, projects, resources, [{ externalId: "cardid", boardExternalId: "shortboard" }]), projects[0]);
});

test("Trello assignments match the connected board by its short link before creating a task", () => {
  const item = {
    provider: "trello",
    connectionId: "queue-account",
    sourceId: "0123456789abcdef01234567",
    sourceShortLink: "shortboard",
    url: "https://trello.com/c/cardid/task",
  };
  const connectedResources = resources.map((resource) => ({ ...resource, connectionId: "project-account" }));
  assert.equal(projectForQueueEntry({ item }, projects, connectedResources), projects[0]);
  assert.equal(projectForQueueEntry({ item, task: { projectId: "other" } }, projects, connectedResources), projects[0]);
});

test("a linked task breaks the tie when its board is connected to several projects", () => {
  const board = { ...resources[2], connectionId: "trello-account" };
  const sharedResources = [board, { ...board, projectId: "other" }];
  const item = {
    provider: "trello",
    connectionId: "trello-account",
    sourceId: "0123456789abcdef01234567",
    sourceShortLink: "shortboard",
    url: "https://trello.com/c/cardid/task",
  };

  assert.equal(projectForQueueEntry({ item: { ...item, linkedTask: { projectId: "app" } } }, projects, sharedResources), projects[0]);
  assert.equal(projectForQueueEntry({ item, task: { projectId: "other" } }, projects, sharedResources), projects[1]);
  assert.equal(projectForQueueEntry({ item }, projects, sharedResources), null);
});

test("unassigned cards use the project that other linked cards on their shared board agree on", () => {
  const board = { ...resources[2], connectionId: "trello-account" };
  const sharedResources = [board, { ...board, projectId: "other" }];
  const item = {
    provider: "trello",
    connectionId: "trello-account",
    sourceId: "board-id",
    sourceShortLink: "shortboard",
    url: "https://trello.com/c/security-update",
  };
  const sibling = { item: { ...item, url: "https://trello.com/c/first-card" }, task: { projectId: "app" } };
  const unrelated = { item: { ...item, sourceId: "another-board" }, task: { projectId: "other" } };
  const unanimous = indexTrelloBoardProjects([sibling, unrelated, { item }]);
  assert.equal(projectForQueueEntry({ item }, projects, sharedResources, [], unanimous), projects[0]);

  const conflicting = indexTrelloBoardProjects([sibling, { item, task: { projectId: "other" } }]);
  assert.equal(projectForQueueEntry({ item }, projects, sharedResources, [], conflicting), null);
});

test("Jira issues resolve their project with the correct site", () => {
  for (const path of ["/browse/APP-12", "/jira/browse/APP-12"]) {
    assert.equal(projectForQueueEntry({ url: `https://team.atlassian.net${path}` }, projects, resources), projects[0]);
  }
  assert.equal(projectForQueueEntry({ url: "https://other.atlassian.net/browse/APP-12" }, projects, resources), null);
});

test("unmatched, ambiguous, and unrelated items keep their fallback icon", () => {
  assert.equal(projectForQueueEntry({ rawText: "Take a note" }, projects, resources), null);
  assert.equal(projectForQueueEntry({ url: "https://other.example.com/team/app/-/issues/9" }, projects, resources), null);
  assert.equal(projectForQueueEntry({ url: "https://github.com/acme/app/pull/9" }, projects, [...resources, { ...resources[0], projectId: "other" }]), null);
  assert.equal(projectForQueueEntry({ kind: "file", title: "https://github.com/acme/app" }, projects, resources), null);
});

test("the queue account can disambiguate a source connected to multiple projects", () => {
  const connectedResources = [
    { ...resources[0], connectionId: "original" },
    { ...resources[0], projectId: "other", connectionId: "second" },
  ];
  const item = { url: "https://github.com/acme/app/pull/9", connectionId: "original" };
  assert.equal(projectForQueueEntry({ item }, projects, connectedResources), projects[0]);
  assert.equal(projectForQueueEntry({ item: { ...item, connectionId: "unrelated" } }, projects, connectedResources), null);
});

test("project Work and Reviews only include their connected or linked requests", () => {
  const rows = [
    { key: "connected", item: { url: "https://github.com/acme/app/pull/42" } },
    { key: "linked", item: { url: "https://gitlab.example.com/team/unconnected/-/merge_requests/12" }, task: { projectId: "app" } },
    { key: "other", item: { url: "https://github.com/acme/other/pull/9" }, task: { projectId: "other" } },
  ];
  const connectedResources = [
    ...resources,
    { projectId: "other", provider: "github", kind: "github_repo", url: "https://github.com/acme/other" },
  ];
  assert.deepEqual(filterProjectRequests(rows, projects[0], connectedResources).map(({ key }) => key), ["connected", "linked"]);
  assert.deepEqual(filterProjectRequests(rows, projects[1], connectedResources).map(({ key }) => key), ["other"]);
});
