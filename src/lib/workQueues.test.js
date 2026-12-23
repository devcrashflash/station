import assert from "node:assert/strict";
import test from "node:test";

import { buildMyWorkRows, buildReviewRows } from "./workQueues.js";

const projects = [{ id: "p1", name: "Launchpad" }];

test("My Work includes older open tasks and consolidates linked assignments and reviews", () => {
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

  const rows = buildMyWorkRows(
    [...olderTasks, jiraTask, reviewTask, done],
    [{ ...jira, linkedTask: jiraTask, sortAt: 50 }],
    [review],
    projects,
  );

  assert.equal(rows.length, 26);
  assert.equal(rows[0].task.id, jiraTask.id);
  assert.match(rows[0].detail, /Jira · Launchpad/);
  assert.equal(rows.at(-1).task.id, "task-0");

  const afterReview = buildMyWorkRows([reviewTask], [], [], projects);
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
});
