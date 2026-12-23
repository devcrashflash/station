import { defaultQuickstartRules } from "./terminalQuickstart.js";
import test from "node:test";
import assert from "node:assert/strict";

import {
  api,
  isPullRequestResource,
  normalizeBaseUrl,
  normalizeConnectionInput,
  normalizeRepoUrl,
  repoUrlFromPullRequestUrl,
  selectBestConnection,
  validateAiPromptForTest,
  validateCalendarAccountInputForTest,
  validateConnectionForTest,
} from "./api.js";
import {
  DEFAULT_PROJECT_COLOR,
  getProjectInitial,
  normalizeProjectColor,
} from "./projectAvatar.js";
import { DEFAULT_TERMINAL_SHORTCUTS } from "./terminalShortcuts.js";
import {
  TERMINAL_SHELL_INTEGRATION_DESKTOP_REQUIRED_STATUS,
  terminalShellIntegrationBadgeText,
  terminalShellIntegrationDetailText,
  terminalShellIntegrationStatusText,
} from "./terminalShellIntegration.js";
import { parseSmartInput } from "./smartInputParser.js";

const connections = [
  {
    id: "gitlab_com",
    provider: "gitlab",
    name: "GitLab.com",
    baseUrl: "https://gitlab.com",
  },
  {
    id: "gitlab_self",
    provider: "gitlab",
    name: "Self-hosted GitLab",
    baseUrl: "https://gitlab.example.org",
  },
  {
    id: "github",
    provider: "github",
    name: "GitHub",
    baseUrl: "https://github.com",
  },
];

test("selects enabled connection by provider and host", () => {
  const parsed = parseSmartInput("https://gitlab.example.org/acme/app/-/merge_requests/7");

  const connection = selectBestConnection(
    connections,
    ["gitlab_com", "gitlab_self", "github"],
    parsed,
  );

  assert.equal(connection.id, "gitlab_self");
});

test("does not select disabled matching connections", () => {
  const parsed = parseSmartInput("https://gitlab.example.org/acme/app/-/merge_requests/7");

  const connection = selectBestConnection(connections, ["gitlab_com", "github"], parsed);

  assert.equal(connection.id, "gitlab_com");
});

test("does not cross provider boundaries", () => {
  const parsed = parseSmartInput("https://github.com/acme/app/pull/42");

  const connection = selectBestConnection(connections, ["gitlab_com", "gitlab_self"], parsed);

  assert.equal(connection, null);
});

test("validates local connection test requirements", () => {
  assert.equal(
    validateConnectionForTest({ provider: "github", baseUrl: "https://github.com", token: "" }),
    "Token is required.",
  );
  assert.equal(
    validateConnectionForTest({ provider: "trello", token: "token" }),
    "Trello API key is required.",
  );
  assert.equal(validateConnectionForTest({ provider: "trello", apiKey: "key", token: "token" }), "");
  assert.equal(
    validateConnectionForTest({
      provider: "gitlab",
      baseUrl: "https://gitlab.example.org",
      token: "token",
    }),
    "",
  );
});

test("normalizes draft connection test inputs", () => {
  assert.deepEqual(
    normalizeConnectionInput({ provider: "trello", baseUrl: "https://ignored.example.com", apiKey: "key", token: "token" }),
    { provider: "trello", baseUrl: "https://api.trello.com", apiKey: "key", token: "token" },
  );
  assert.deepEqual(
    normalizeConnectionInput({ provider: "gitlab", baseUrl: "gitlab.example.org/", apiKey: "ignored", token: "token" }),
    { provider: "gitlab", baseUrl: "https://gitlab.example.org", apiKey: null, token: "token" },
  );
});

test("validates draft calendar test requirements", () => {
  assert.equal(validateCalendarAccountInputForTest({ provider: "caldav", serverUrl: "", username: "user", password: "secret" }), "Calendar server URL is required.");
  assert.equal(validateCalendarAccountInputForTest({ provider: "caldav", serverUrl: "https://calendar.example.com", username: "", password: "secret" }), "Calendar username and password are required.");
  assert.equal(validateCalendarAccountInputForTest({ provider: "caldav", serverUrl: "https://calendar.example.com", username: "user", password: "secret" }), "");
  assert.equal(validateCalendarAccountInputForTest({ provider: "ical", url: "", id: null }), "Enter the secret iCal URL.");
  assert.equal(validateCalendarAccountInputForTest({ provider: "ical", url: "", id: "calendar_1" }), "");
  assert.equal(validateCalendarAccountInputForTest({ provider: "google" }), "Unsupported calendar provider: google");
});

test("local draft connection tests do not persist input", async () => {
  let stored = JSON.stringify({
    connections: [{ id: "saved", provider: "github", name: "Saved", baseUrl: "https://github.com", token: "saved-token" }],
  });
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
  };

  const before = await api.listConnections();
  const result = await api.testConnectionInput({ provider: "gitlab", name: "Draft", baseUrl: "gitlab.example.org", token: "draft-token" });

  assert.equal(result.ok, false);
  assert.match(result.message, /desktop app/);
  assert.deepEqual(await api.listConnections(), before);
  assert.equal(stored.includes("draft-token"), false);
});

test("validates AI Prompt agents, names, and case-insensitive uniqueness", () => {
  const existing = [{ id: "prompt_1", agentType: "codex", agentOrigin: "desktop", name: "Implement ticket", icon: "hammer" }];
  assert.equal(validateAiPromptForTest({ agentType: "other", name: "Prompt", icon: "hammer" }, existing), "AI Prompt agent must be Codex or Claude.");
  assert.equal(validateAiPromptForTest({ agentType: "codex", agentOrigin: "other", name: "Prompt", icon: "hammer" }, existing), "AI Prompt source must be CLI or Desktop.");
  assert.equal(validateAiPromptForTest({ agentType: "codex", agentOrigin: "desktop", name: "Prompt", icon: "other" }, existing), "AI Prompt icon is not supported.");
  assert.equal(validateAiPromptForTest({ agentType: "codex", agentOrigin: "desktop", name: "  ", icon: "hammer" }, existing), "AI Prompt name is required.");
  assert.equal(
    validateAiPromptForTest({ agentType: "claude", agentOrigin: "cli", name: "implement ticket", icon: "review" }, existing),
    "An AI Prompt with this name already exists.",
  );
  assert.equal(validateAiPromptForTest({ id: "prompt_1", agentType: "claude", agentOrigin: "cli", name: "IMPLEMENT TICKET", icon: "review" }, existing), "");
});

test("local fallback stores, updates, lists, and deletes AI Prompts", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
  };

  const codex = await api.saveAiPrompt({ agentType: "codex", agentOrigin: "desktop", name: " Implement ticket ", icon: "hammer", promptText: " Fix it carefully. " });
  const claude = await api.saveAiPrompt({ agentType: "claude", agentOrigin: "cli", name: "Review ticket", icon: "review", promptText: "" });
  assert.equal(codex.name, "Implement ticket");
  assert.equal("mode" in codex, false);
  assert.equal(codex.promptText, "Fix it carefully.");
  assert.deepEqual((await api.listAiPrompts()).map(({ name }) => name), ["Implement ticket", "Review ticket"]);

  const updated = await api.saveAiPrompt({ id: codex.id, agentType: "claude", agentOrigin: "desktop", name: "Ship ticket", icon: "target", promptText: "" });
  assert.equal(updated.id, codex.id);
  assert.equal(updated.agentType, "claude");
  await assert.rejects(
    async () => api.saveAiPrompt({ agentType: "codex", agentOrigin: "cli", name: "ship ticket", icon: "clock", promptText: "" }),
    /already exists/,
  );

  await api.deleteAiPrompt({ id: claude.id });
  assert.deepEqual((await api.listAiPrompts()).map(({ id }) => id), [codex.id]);
});

test("local fallback migrates legacy AI Agents into AI Prompts", async () => {
  let stored = JSON.stringify({
    projects: [{ id: "project_1", name: "Legacy" }],
    aiAgents: [{ id: "agent_1", type: "codex", name: "Legacy Codex", mode: "plan", createdAt: 1, updatedAt: 2 }],
  });
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
  };

  assert.deepEqual(await api.listAiPrompts(), [{
    id: "agent_1",
    agentType: "codex",
    agentOrigin: "desktop",
    name: "Legacy Codex",
    icon: "sparkles",
    promptText: "",
    createdAt: 1,
    updatedAt: 2,
  }]);
  assert.equal(JSON.parse(stored).aiAgents, undefined);
  assert.equal("mode" in JSON.parse(stored).aiPrompts[0], false);
});

test("local fallback strips legacy AI Prompt modes", async () => {
  let stored = JSON.stringify({
    aiPrompts: [
      { id: "prompt_1", agentType: "codex", name: "Codex", icon: "hammer", mode: "plan", promptText: "", createdAt: 1, updatedAt: 1 },
      { id: "prompt_2", agentType: "claude", name: "Claude", icon: "review", mode: "agent", promptText: "", createdAt: 1, updatedAt: 1 },
    ],
  });
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
  };

  assert.deepEqual(
    (await api.listAiPrompts()).map(({ agentType }) => agentType),
    ["claude", "codex"],
  );
  assert.equal(JSON.parse(stored).aiPrompts.every((prompt) => !("mode" in prompt)), true);
});

test("local fallback imports legacy AI Studio state into Station storage", async () => {
  const values = new Map([
    ["dev-crash-flash-ai-studio-state", JSON.stringify({
      projects: [{ id: "project_1", name: "Legacy project" }],
    })],
  ]);
  global.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };

  assert.deepEqual(
    (await api.listProjects()).map(({ id, name }) => ({ id, name })),
    [{ id: "project_1", name: "Legacy project" }],
  );
  assert.deepEqual(
    JSON.parse(values.get("devcrashflash-station-state"))
      .projects.map(({ id, name }) => ({ id, name })),
    [{ id: "project_1", name: "Legacy project" }],
  );
  assert.equal(values.has("dev-crash-flash-ai-studio-state"), true);
});

test("local fallback prefers existing Station state over legacy storage", async () => {
  const values = new Map([
    ["devcrashflash-station-state", JSON.stringify({
      projects: [{ id: "project_station", name: "Station project" }],
    })],
    ["dev-crash-flash-ai-studio-state", JSON.stringify({
      projects: [{ id: "project_legacy", name: "Legacy project" }],
    })],
  ]);
  global.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
  };

  assert.deepEqual(
    (await api.listProjects()).map(({ id, name }) => ({ id, name })),
    [{ id: "project_station", name: "Station project" }],
  );
});

test("local fallback stores terminal settings and restores defaults", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
  };

  assert.deepEqual(await api.listTerminalSettings(), {
    enabled: true,
    newTabDirectory: null,
    newPaneDirectory: null,
    inactivePaneOpacity: 0.65,
    closeTerminalsOnAppExit: false,
    copyOnSelection: true,
    showProjectIcons: true,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    fontFace: null,
    fontWeight: 400,
    fontStyle: "normal",
    fontSize: 13,
    lineHeight: 100,
    horizontalSpacing: 100,
    scrollbackLines: 10000,
    shortcuts: DEFAULT_TERMINAL_SHORTCUTS,
    quickstartRules: defaultQuickstartRules(),
    profileDirectory: "~",
  });
  assert.deepEqual(await api.saveTerminalSettings({
    newTabDirectory: " /projects/app ",
    newPaneDirectory: " /projects/tests ",
    inactivePaneOpacity: 0.5,
    closeTerminalsOnAppExit: true,
    copyOnSelection: false,
    showProjectIcons: false,
    fontFamily: "JetBrains Mono, monospace",
    fontFace: null,
    fontWeight: 100,
    fontStyle: "italic",
    fontSize: 15,
    lineHeight: 1.2,
    horizontalSpacing: 1.2,
    scrollbackLines: 25000,
  }), {
    enabled: true,
    newTabDirectory: "/projects/app",
    newPaneDirectory: "/projects/tests",
    inactivePaneOpacity: 0.5,
    closeTerminalsOnAppExit: true,
    copyOnSelection: false,
    showProjectIcons: false,
    fontFamily: "JetBrains Mono, monospace",
    fontFace: null,
    fontWeight: 100,
    fontStyle: "italic",
    fontSize: 15,
    lineHeight: 120,
    horizontalSpacing: 120,
    scrollbackLines: 25000,
    shortcuts: DEFAULT_TERMINAL_SHORTCUTS,
    quickstartRules: defaultQuickstartRules(),
    profileDirectory: "~",
  });
  assert.deepEqual(await api.saveTerminalSettings({ newTabDirectory: "", newPaneDirectory: "", inactivePaneOpacity: 0.65, closeTerminalsOnAppExit: false, fontFamily: "", fontWeight: 1200, fontStyle: "invalid", fontSize: 13, lineHeight: 1, horizontalSpacing: 3, scrollbackLines: 200000 }), {
    enabled: true,
    newTabDirectory: null,
    newPaneDirectory: null,
    inactivePaneOpacity: 0.65,
    closeTerminalsOnAppExit: false,
    copyOnSelection: false,
    showProjectIcons: false,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
    fontFace: null,
    fontWeight: 900,
    fontStyle: "normal",
    fontSize: 13,
    lineHeight: 100,
    horizontalSpacing: 100,
    scrollbackLines: 100000,
    shortcuts: DEFAULT_TERMINAL_SHORTCUTS,
    quickstartRules: defaultQuickstartRules(),
    profileDirectory: "~",
  });
  assert.equal((await api.saveTerminalSettings({ copyOnSelection: true })).copyOnSelection, true);
  assert.equal((await api.listTerminalSettings()).showProjectIcons, false);
  assert.equal((await api.saveTerminalSettings({ showProjectIcons: true })).showProjectIcons, true);
  const customShortcuts = {
    ...DEFAULT_TERMINAL_SHORTCUTS,
    search: "Alt+KeyS",
  };
  assert.deepEqual((await api.saveTerminalSettings({ shortcuts: customShortcuts })).shortcuts, customShortcuts);
  assert.deepEqual((await api.listTerminalSettings()).shortcuts, customShortcuts);
  await assert.rejects(api.saveTerminalSettings({
    shortcuts: { ...customShortcuts, clear: "Alt+KeyS" },
  }), /unique shortcut/);
  await assert.rejects(api.saveTerminalSettings({
    shortcuts: { ...customShortcuts, search: "CommandOrControl+KeyW" },
  }), /cannot replace/);
  assert.deepEqual(await api.listTerminalFonts(), []);
});

test("local fallback reports Shift+Enter shell integration as desktop-only", async () => {
  assert.deepEqual(
    await api.terminalShellIntegrationStatus(),
    TERMINAL_SHELL_INTEGRATION_DESKTOP_REQUIRED_STATUS,
  );
  await assert.rejects(api.installTerminalShellIntegration(), /requires the desktop app/);
  await assert.rejects(api.uninstallTerminalShellIntegration(), /requires the desktop app/);
});

test("formats Shift+Enter shell integration status states", () => {
  assert.equal(terminalShellIntegrationBadgeText(null), "Checking");
  assert.equal(
    terminalShellIntegrationStatusText({ supported: false, message: "No supported shell." }),
    "No supported shell.",
  );
  assert.equal(terminalShellIntegrationBadgeText({ supported: false }), "Unsupported");
  assert.equal(
    terminalShellIntegrationStatusText({ supported: true, installed: false, shell: "zsh" }),
    "Available for zsh, not installed.",
  );
  assert.equal(
    terminalShellIntegrationStatusText({ supported: true, installed: true, shell: "fish" }),
    "Installed for fish.",
  );
  assert.match(
    terminalShellIntegrationDetailText({ supported: true, installed: true }),
    /Open a new terminal session/,
  );
});

test("local fallback stores command settings and defaults Review to enabled", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
  };

  assert.deepEqual(await api.listCommandSettings(), {
    reviewEnabled: true,
  });
  assert.deepEqual(await api.saveCommandSettings({ reviewEnabled: false }), {
    reviewEnabled: false,
  });
  assert.deepEqual(await api.listCommandSettings(), {
    reviewEnabled: false,
  });
  assert.deepEqual(await api.saveCommandSettings({ reviewEnabled: true }), {
    reviewEnabled: true,
  });

  stored = JSON.stringify({ commandSettings: "malformed" });
  assert.deepEqual(await api.listCommandSettings(), {
    reviewEnabled: true,
  });
});

test("local fallback stores AI session source settings and fills missing defaults", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
  };

  assert.deepEqual(await api.listAiSessionSettings(), {
    enabled: true,
    codexCli: true,
    codexDesktop: true,
    claudeCli: true,
    claudeDesktop: true,
    foregroundRefreshIntervalSeconds: 5,
    backgroundRefreshIntervalSeconds: 5,
    doneStateDurationSeconds: 10_800,
  });
  assert.deepEqual(await api.saveAiSessionSettings({
    codexCli: false,
    claudeDesktop: false,
    refreshIntervalSeconds: 60,
    doneStateDurationSeconds: 21_600,
  }), {
    enabled: true,
    codexCli: false,
    codexDesktop: true,
    claudeCli: true,
    claudeDesktop: false,
    foregroundRefreshIntervalSeconds: 60,
    backgroundRefreshIntervalSeconds: 5,
    doneStateDurationSeconds: 21_600,
  });
  assert.deepEqual(await api.listAiSessionSettings(), {
    enabled: true,
    codexCli: false,
    codexDesktop: true,
    claudeCli: true,
    claudeDesktop: false,
    foregroundRefreshIntervalSeconds: 60,
    backgroundRefreshIntervalSeconds: 5,
    doneStateDurationSeconds: 21_600,
  });
});

test("local fallback keeps AI session actions identifier-only and desktop-gated", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
  };
  assert.deepEqual((await api.latestAiSessions()).archivedSessions, []);
  const monitorStatus = await api.latestAiSessionStatus();
  assert.equal(monitorStatus.revision, "browser-empty");
  assert.equal(monitorStatus.lastRefreshedAt > 0, true);
  assert.equal(monitorStatus.waitingSessionCount, 0);
  assert.deepEqual(monitorStatus.waitingTerminalTabIds, []);
  assert.equal(await api.setAiSessionMonitorViewActive({ active: true }), null);

  await assert.rejects(
    api.archiveAiSession({ provider: "codex", sessionId: "bad;id" }),
    /Invalid/,
  );
  await assert.rejects(
    api.archiveAiSession({ provider: "codex", sessionId: "session-1" }),
    /requires the desktop app/,
  );

  await api.restoreAiSession({ provider: "codex", sessionId: "session-1" });
  assert.deepEqual((await api.listAiSessions({
    since: 0,
    settings: {},
  })).archivedSessions, []);
});

test("normalizes base urls without a scheme", () => {
  assert.equal(normalizeBaseUrl("gitlab.example.org"), "https://gitlab.example.org");
  assert.equal(normalizeBaseUrl("https://gitlab.example.org/"), "https://gitlab.example.org");
  assert.equal(normalizeBaseUrl("http://gitlab.example.org"), "http://gitlab.example.org");
});

test("normalizes repository urls for local resource matching", () => {
  assert.equal(normalizeRepoUrl("https://github.com/Owner/Repo.git/"), "github.com/owner/repo");
  assert.equal(normalizeRepoUrl("git@github.com:Owner/Repo.git"), "github.com/owner/repo");
  assert.equal(normalizeRepoUrl("ssh://git@gitlab.example.org/group/app.git"), "gitlab.example.org/group/app");
});

test("detects pull request resources and derives repo urls", () => {
  assert.equal(isPullRequestResource({ kind: "pull_request" }), true);
  assert.equal(isPullRequestResource({ kind: "merge_request" }), true);
  assert.equal(isPullRequestResource({ kind: "github_issue" }), false);
  assert.equal(
    repoUrlFromPullRequestUrl("https://github.com/owner/repo/pull/42"),
    "https://github.com/owner/repo",
  );
  assert.equal(
    repoUrlFromPullRequestUrl("https://gitlab.example.org/group/app/-/merge_requests/7"),
    "https://gitlab.example.org/group/app",
  );
});

test("local fallback stores and updates project colors", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const project = await api.createProject({ name: "Access", color: "#16A34A" });
  assert.equal(project.color, "#16a34a");

  const updated = await api.updateProject({ id: project.id, color: "#dc2626" });
  assert.equal(updated.color, "#dc2626");
});

test("local fallback review request feed is transient", async () => {
  let stored = JSON.stringify({
    smartInboxTodos: [{
      id: "smart_inbox_todo_1",
      kind: "text",
      title: "Existing todo",
      rawText: "Existing todo",
      createdAt: 1,
      updatedAt: 1,
    }],
    pullRequests: [{
      id: "pr_1",
      projectId: "project_1",
      provider: "github",
      repoUrl: "https://github.com/acme/app",
      prUrl: "https://github.com/acme/app/pull/1",
      title: "Tracked elsewhere",
    }],
  });
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const result = await api.listSmartInboxProviderItems({ provider: "github" });
  const state = JSON.parse(stored);

  assert.deepEqual(result, { items: [], warnings: [], syncRuns: [] });
  assert.equal(state.smartInboxTodos.length, 1);
  assert.equal(state.pullRequests.length, 1);
});

test("local fallback discovers, disables, and retains smart inbox source settings", async () => {
  let stored = JSON.stringify({
    connections: [{ id: "connection_1", provider: "github", name: "GitHub" }],
    smartInboxProviderItems: [{
      provider: "github",
      connectionId: "connection_1",
      connectionName: "GitHub",
      sourceId: "acme/app",
      sourceName: "acme/app",
      externalId: "acme/app#42",
      title: "Review me",
      url: "https://github.com/acme/app/pull/42",
    }],
  });
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
  };

  const discovered = await api.listSmartInboxProviderSources({ provider: "github" });
  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].enabled, true);

  await api.updateSmartInboxProviderSources({
    provider: "github",
    changes: [{ connectionId: "connection_1", sourceId: "acme/app", enabled: false }],
  });

  const state = JSON.parse(stored);
  assert.deepEqual(state.smartInboxProviderItems, []);
  assert.equal(state.smartInboxProviderSources[0].enabled, false);
  assert.equal((await api.listSmartInboxProviderSources({ provider: "github" })).length, 1);
  assert.deepEqual((await api.listSmartInboxProviderItems({ provider: "github" })).items, []);
});

test("local fallback keeps matching source names independent across connections", async () => {
  let stored = JSON.stringify({
    connections: [
      { id: "connection_1", provider: "gitlab", name: "GitLab One" },
      { id: "connection_2", provider: "gitlab", name: "GitLab Two" },
    ],
    smartInboxProviderItems: ["connection_1", "connection_2"].map((connectionId, index) => ({
      provider: "gitlab",
      connectionId,
      connectionName: `GitLab ${index + 1}`,
      sourceId: "acme/app",
      sourceName: "acme/app",
      externalId: `acme/app!${index + 1}`,
      title: `Review ${index + 1}`,
      url: `https://gitlab-${index + 1}.example/acme/app/-/merge_requests/${index + 1}`,
    })),
  });
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
  };

  assert.equal((await api.listSmartInboxProviderSources({ provider: "gitlab" })).length, 2);
  await api.updateSmartInboxProviderSources({
    provider: "gitlab",
    changes: [{ connectionId: "connection_1", sourceId: "acme/app", enabled: false }],
  });

  const sources = await api.listSmartInboxProviderSources({ provider: "gitlab" });
  assert.equal(sources.find(({ connectionId }) => connectionId === "connection_1").enabled, false);
  assert.equal(sources.find(({ connectionId }) => connectionId === "connection_2").enabled, true);
  assert.equal((await api.listSmartInboxProviderItems({ provider: "gitlab" })).items.length, 1);
});

test("local fallback keeps linked provider items and exposes the latest project task", async () => {
  const providerCases = [
    ["trello", "trello_card", "card123"],
    ["github", "pull_request", "owner/repo#42"],
    ["gitlab", "merge_request", "group/app!17"],
  ];
  let stored = JSON.stringify({
    projects: [{ id: "project_1", name: "Studio" }],
    connections: providerCases.map(([provider]) => ({
      id: `${provider}_connection`,
      provider,
      name: provider,
    })),
    tasks: providerCases.flatMap(([provider], index) => ([
      {
        id: `${provider}_old`,
        projectId: "project_1",
        title: `${provider} old task`,
        body: "",
        status: "open",
        createdAt: 1,
        updatedAt: index + 1,
      },
      {
        id: `${provider}_new`,
        projectId: "project_1",
        title: `${provider} current task`,
        body: "",
        status: "open",
        createdAt: 1,
        updatedAt: index + 10,
      },
    ])),
    taskLinks: providerCases.flatMap(([provider, kind, externalId]) => ([
      {
        taskId: `${provider}_old`,
        provider,
        kind,
        externalId,
        url: `https://example.org/${provider}/linked`,
      },
      {
        taskId: `${provider}_new`,
        provider,
        kind,
        externalId,
        url: `https://example.org/${provider}/linked`,
      },
    ])),
    smartInboxProviderItems: providerCases.flatMap(([provider, _kind, externalId]) => ([
      {
        provider,
        connectionId: `${provider}_connection`,
        connectionName: provider,
        sourceId: `${provider}_source`,
        sourceName: `${provider} source`,
        externalId,
        title: `${provider} linked`,
        url: `https://example.org/${provider}/linked`,
      },
      {
        provider,
        connectionId: `${provider}_connection`,
        connectionName: provider,
        sourceId: `${provider}_source`,
        sourceName: `${provider} source`,
        externalId: `${externalId}-unlinked`,
        title: `${provider} unlinked`,
        url: `https://example.org/${provider}/unlinked`,
      },
    ])),
  });
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
  };

  for (const [provider] of providerCases) {
    const result = await api.listSmartInboxProviderItems({ provider });
    assert.equal(result.items.length, 2);
    assert.equal(
      result.items.find((item) => item.title.endsWith("linked") && !item.title.endsWith("unlinked"))
        .linkedTask.id,
      `${provider}_new`,
    );
    assert.equal(result.items.find((item) => item.title.endsWith("unlinked")).linkedTask, null);
  }
});

test("local fallback normalizes legacy project colors", async () => {
  let stored = JSON.stringify({
    projects: [{ id: "project_1", name: "Access", icon: "FolderKanban" }],
  });
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const projects = await api.listProjects();

  assert.equal(projects[0].color, DEFAULT_PROJECT_COLOR);
  assert.equal(JSON.parse(stored).projects[0].color, DEFAULT_PROJECT_COLOR);
});

test("local fallback stores multiple local resources for the same repo and filters by repo", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const project = await api.createProject({ name: "Access" });
  const first = await api.saveLocalResource({
    projectId: project.id,
    path: "/work/access",
    expectedProvider: "github",
    expectedRepoUrl: "https://github.com/owner/repo",
  });
  const second = await api.saveLocalResource({
    projectId: project.id,
    path: "/tmp/access",
    expectedProvider: "github",
    expectedRepoUrl: "git@github.com:owner/repo.git",
  });
  await api.saveLocalResource({
    projectId: project.id,
    path: "/tmp/other",
    expectedProvider: "gitlab",
    expectedRepoUrl: "https://gitlab.example.org/group/app",
  });

  const matches = await api.listLocalResources({
    projectId: project.id,
    repoUrl: "https://github.com/owner/repo.git",
  });

  assert.equal(matches.length, 2);
  assert.notEqual(first.id, second.id);
  assert.deepEqual(new Set(matches.map((item) => item.path)), new Set(["/work/access", "/tmp/access"]));
});

test("local fallback stores directories with derived names", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const directory = await api.saveDirectory({ path: "/work/customer-portal" });

  assert.match(directory.id, /^directory_/);
  assert.equal(directory.path, "/work/customer-portal");
  assert.equal(directory.name, "customer-portal");
  assert.equal(typeof directory.createdAt, "number");
  assert.equal(typeof directory.updatedAt, "number");
});

test("local fallback updates duplicate directories instead of duplicating them", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const first = await api.saveDirectory({ path: "/work/customer-portal" });
  const second = await api.saveDirectory({ path: "/work/customer-portal" });
  const directories = await api.listDirectories();

  assert.equal(first.id, second.id);
  assert.equal(directories.length, 1);
  assert.equal(directories[0].path, "/work/customer-portal");
});

test("local fallback deletes selected directories", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const first = await api.saveDirectory({ path: "/work/customer-portal" });
  const second = await api.saveDirectory({ path: "/work/design-system" });

  await api.deleteDirectory({ id: first.id });

  const directories = await api.listDirectories();
  assert.deepEqual(directories.map((directory) => directory.id), [second.id]);
});

test("local fallback cannot inspect recent configured directory files", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  await api.saveDirectory({ path: "/work/customer-portal" });

  assert.deepEqual(await api.listRecentDirectoryFiles(), []);
});

test("local fallback stores text smart inbox todos without creating tasks", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const todo = await api.createSmartInboxTodo({
    kind: "text",
    rawText: "Review onboarding",
  });

  assert.match(todo.id, /^smart_inbox_todo_/);
  assert.equal(todo.title, "Review onboarding");
  assert.equal(todo.rawText, "Review onboarding");
  assert.deepEqual(await api.listTasks({ projectId: null }), []);
});

test("local fallback stores link smart inbox todos without creating resources", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  await api.createSmartInboxTodo({
    kind: "text",
    title: "Trello card",
    rawText: "https://trello.com/c/card123/review-auth",
  });

  const state = JSON.parse(stored);
  assert.equal(state.smartInboxTodos.length, 1);
  assert.deepEqual(state.tasks || [], []);
  assert.deepEqual(state.resources || [], []);
});

test("local fallback stores file smart inbox todos without reading file content", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const todo = await api.createSmartInboxTodo({
    kind: "file",
    filePath: "/tmp/archive.zip",
    fileName: "archive.zip",
    mimeType: "application/zip",
  });

  assert.equal(todo.kind, "file");
  assert.equal(todo.title, "archive.zip");
  assert.equal(todo.filePath, "/tmp/archive.zip");
  assert.equal(todo.mimeType, "application/zip");
  assert.equal(todo.fileMissing, false);
  assert.deepEqual(await api.listTasks({ projectId: null }), []);
});

test("local fallback reuses duplicate file smart inbox todos by path", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };
  const originalNow = Date.now;
  let timestamp = 1000;
  Date.now = () => timestamp++;
  try {
    const first = await api.createSmartInboxTodo({
      kind: "file",
      filePath: "/tmp/archive.zip",
      fileName: "archive.zip",
      mimeType: "application/zip",
    });
    const duplicate = await api.createSmartInboxTodo({
      kind: "file",
      filePath: "  /tmp/archive.zip  ",
      fileName: "archive-latest.zip",
      mimeType: "application/octet-stream",
    });

    const todos = await api.listSmartInboxTodos();
    assert.equal(duplicate.id, first.id);
    assert.equal(todos.length, 1);
    assert.equal(todos[0].fileName, "archive-latest.zip");
    assert.equal(todos[0].filePath, "/tmp/archive.zip");
    assert.ok(todos[0].updatedAt > first.updatedAt);
  } finally {
    Date.now = originalNow;
  }
});

test("local fallback duplicate file todo moves to top", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };
  const originalNow = Date.now;
  let timestamp = 2000;
  Date.now = () => timestamp++;
  try {
    const first = await api.createSmartInboxTodo({
      kind: "file",
      filePath: "/tmp/first.txt",
      fileName: "first.txt",
      mimeType: "text/plain",
    });
    const second = await api.createSmartInboxTodo({
      kind: "file",
      filePath: "/tmp/second.txt",
      fileName: "second.txt",
      mimeType: "text/plain",
    });

    await api.createSmartInboxTodo({
      kind: "file",
      filePath: "/tmp/first.txt",
      fileName: "first.txt",
      mimeType: "text/plain",
    });

    const todos = await api.listSmartInboxTodos();
    assert.equal(todos.length, 2);
    assert.equal(todos[0].id, first.id);
    assert.equal(todos[1].id, second.id);
  } finally {
    Date.now = originalNow;
  }
});

test("local fallback allows repeated text smart inbox todos", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const first = await api.createSmartInboxTodo({
    kind: "text",
    rawText: "Review onboarding",
  });
  const second = await api.createSmartInboxTodo({
    kind: "text",
    rawText: "Review onboarding",
  });

  const todos = await api.listSmartInboxTodos();
  assert.equal(todos.length, 2);
  assert.notEqual(first.id, second.id);
});

test("local fallback updates smart inbox todos without creating tasks", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };
  const originalNow = Date.now;
  let timestamp = 3000;
  Date.now = () => timestamp++;
  try {
    const textTodo = await api.createSmartInboxTodo({
      kind: "text",
      rawText: "Original todo",
    });
    const fileTodo = await api.createSmartInboxTodo({
      kind: "file",
      filePath: "/tmp/archive.zip",
      fileName: "archive.zip",
      mimeType: "application/zip",
    });

    const updatedText = await api.updateSmartInboxTodo({
      id: textTodo.id,
      rawText: "\n  Updated todo\nKeep these details",
    });
    const updatedFile = await api.updateSmartInboxTodo({
      id: fileTodo.id,
      title: "  Release archive\nKeep for deployment  ",
    });

    assert.equal(updatedText.title, "Updated todo");
    assert.equal(updatedText.rawText, "\n  Updated todo\nKeep these details");
    assert.equal(updatedText.createdAt, textTodo.createdAt);
    assert.ok(updatedText.updatedAt > textTodo.updatedAt);
    assert.equal(updatedFile.title, "Release archive\nKeep for deployment");
    assert.equal(updatedFile.filePath, fileTodo.filePath);
    assert.equal(updatedFile.fileName, fileTodo.fileName);
    assert.equal(updatedFile.mimeType, fileTodo.mimeType);
    assert.equal(updatedFile.createdAt, fileTodo.createdAt);
    assert.equal((await api.listSmartInboxTodos())[0].id, fileTodo.id);
    assert.deepEqual(await api.listTasks({ projectId: null }), []);
  } finally {
    Date.now = originalNow;
  }
});

test("local fallback validates kind-specific smart inbox todo updates", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const textTodo = await api.createSmartInboxTodo({ kind: "text", rawText: "Text todo" });
  const fileTodo = await api.createSmartInboxTodo({
    kind: "file",
    filePath: "/tmp/file.txt",
    fileName: "file.txt",
  });

  await assert.rejects(
    api.updateSmartInboxTodo({ id: textTodo.id, rawText: "   " }),
    /content cannot be blank/i,
  );
  await assert.rejects(
    api.updateSmartInboxTodo({ id: textTodo.id, title: "Wrong field" }),
    /only update rawText/i,
  );
  await assert.rejects(
    api.updateSmartInboxTodo({ id: fileTodo.id, title: "" }),
    /title cannot be blank/i,
  );
  await assert.rejects(
    api.updateSmartInboxTodo({ id: fileTodo.id, rawText: "Wrong field" }),
    /only update title/i,
  );
  await assert.rejects(
    api.updateSmartInboxTodo({ id: "missing", rawText: "Missing" }),
    /not found/i,
  );
});

test("local fallback deletes smart inbox todos without touching tasks", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const project = await api.createProject({ name: "Access" });
  await api.createTaskFromInput({
    input: "Existing task",
    parsed: {
      kind: "text",
      provider: null,
      externalId: null,
      url: null,
      title: "Existing task",
      repoUrl: null,
    },
    projectId: project.id,
  });
  const todo = await api.createSmartInboxTodo({
    kind: "text",
    rawText: "Later",
  });

  await api.deleteSmartInboxTodo({ id: todo.id });

  assert.deepEqual(await api.listSmartInboxTodos(), []);
  assert.equal((await api.listTasks({ projectId: project.id })).length, 1);
});

test("local fallback promotion sequence can create a task then remove the todo", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const project = await api.createProject({ name: "Access" });
  const todo = await api.createSmartInboxTodo({
    kind: "text",
    rawText: "Review onboarding",
  });
  const result = await api.createTaskFromInput({
    input: todo.rawText,
    parsed: {
      kind: "text",
      provider: null,
      externalId: null,
      url: null,
      title: todo.title,
      repoUrl: null,
    },
    projectId: project.id,
  });
  await api.deleteSmartInboxTodo({ id: todo.id });

  assert.equal(result.created, true);
  assert.deepEqual(await api.listSmartInboxTodos(), []);
  assert.equal((await api.listTasks({ projectId: project.id })).length, 1);
});

test("local fallback promotion does not duplicate the Inbox title in the task body", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const project = await api.createProject({ name: "Access" });
  const result = await api.createTaskFromInput({
    input: "Tasks: Create Task should not add title as description\n\nMy task",
    parsed: {
      kind: "text",
      provider: null,
      externalId: null,
      url: null,
      title: "Create Task should not add title as description",
      repoUrl: null,
    },
    projectId: project.id,
  });

  assert.equal(result.task.title, "Create Task should not add title as description");
  assert.equal(result.task.body, "My task");
});

test("normalizes project avatar display values", () => {
  assert.equal(normalizeProjectColor("#7C3AED"), "#7c3aed");
  assert.equal(normalizeProjectColor("invalid"), DEFAULT_PROJECT_COLOR);
  assert.equal(getProjectInitial(" access"), "A");
  assert.equal(getProjectInitial(""), "?");
});

test("local fallback flags missing project trello connection on refresh", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const project = await api.createProject({ name: "Access" });
  const result = await api.createTaskFromInput({
    input: "Review auth",
    parsed: {
      kind: "text",
      provider: null,
      externalId: null,
      url: null,
      title: "Review auth",
      repoUrl: null,
    },
    projectId: project.id,
  });
  await api.linkTaskResource({
    taskId: result.task.id,
    provider: "trello",
    kind: "trello_card",
    externalId: "card123",
    url: "https://trello.com/c/card123/review-auth",
  });

  const refreshed = await api.refreshTaskExternalDetails({ taskId: result.task.id });

  assert.equal(refreshed.connectionRequired, true);
  assert.equal(refreshed.task.body, "");
  assert.equal(refreshed.notice, "Please add a Trello connection to this project.");
});

test("local fallback leaves unsupported refresh links unchanged", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const project = await api.createProject({ name: "Access" });
  const result = await api.createTaskFromInput({
    input: "Review issue",
    parsed: {
      kind: "text",
      provider: null,
      externalId: null,
      url: null,
      title: "Review issue",
      repoUrl: null,
    },
    projectId: project.id,
  });
  await api.linkTaskResource({
    taskId: result.task.id,
    provider: "external",
    kind: "external_url",
    externalId: "https://example.com/docs/12",
    url: "https://example.com/docs/12",
  });

  const refreshed = await api.refreshTaskExternalDetails({ taskId: result.task.id });

  assert.equal(refreshed.connectionRequired, false);
  assert.equal(refreshed.task.body, "");
  assert.equal(refreshed.links[0].kind, "external_url");
});

test("local fallback enriches tasks with source metadata and requires github connections for refresh", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const project = await api.createProject({ name: "Access" });
  const result = await api.createTaskFromInput({
    input: "Review issue",
    parsed: {
      kind: "text",
      provider: null,
      externalId: null,
      url: null,
      title: "Review issue",
      repoUrl: null,
    },
    projectId: project.id,
  });
  await api.linkTaskResource({
    taskId: result.task.id,
    provider: "github",
    kind: "github_issue",
    externalId: "owner/repo#12",
    url: "https://github.com/owner/repo/issues/12",
  });

  const tasks = await api.listTasks({ projectId: project.id });
  assert.equal(tasks[0].sourceProvider, "github");
  assert.equal(tasks[0].sourceKind, "github_issue");

  const refreshed = await api.refreshTaskExternalDetails({ taskId: result.task.id });
  assert.equal(refreshed.connectionRequired, true);
  assert.equal(refreshed.notice, "Please add a GitHub connection to this project.");
});

test("local fallback enriches gitlab tasks and requires gitlab connections for refresh", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const project = await api.createProject({ name: "Access" });
  const result = await api.createTaskFromInput({
    input: "Review merge request",
    parsed: {
      kind: "merge_request",
      provider: "gitlab",
      externalId: "owner/repo!12",
      url: "https://gitlab.com/owner/repo/-/merge_requests/12",
      title: "Review merge request",
      repoUrl: "https://gitlab.com/owner/repo",
    },
    projectId: project.id,
  });

  const tasks = await api.listTasks({ projectId: project.id });
  assert.equal(tasks[0].sourceProvider, "gitlab");
  assert.equal(tasks[0].sourceKind, "merge_request");

  const refreshed = await api.refreshTaskExternalDetails({ taskId: result.task.id });
  assert.equal(refreshed.connectionRequired, true);
  assert.equal(refreshed.notice, "Please add a GitLab connection to this project.");
});

test("local fallback auto-connects github repo resources from provider tasks", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const project = await api.createProject({ name: "Access" });
  await api.createTaskFromInput({
    input: "Review issue",
    parsed: {
      kind: "github_issue",
      provider: "github",
      externalId: "owner/repo#12",
      url: "https://github.com/owner/repo/issues/12",
      title: "Review issue",
      repoUrl: "https://github.com/owner/repo",
    },
    projectId: project.id,
  });
  await api.createTaskFromInput({
    input: "Review pull request",
    parsed: {
      kind: "pull_request",
      provider: "github",
      externalId: "owner/repo#13",
      url: "https://github.com/owner/repo/pull/13",
      title: "Review pull request",
      repoUrl: "https://github.com/owner/repo",
    },
    projectId: project.id,
  });

  const resources = await api.listProjectResources({ projectId: project.id });

  assert.equal(resources.length, 1);
  assert.equal(resources[0].provider, "github");
  assert.equal(resources[0].kind, "github_repo");
  assert.equal(resources[0].externalId, "github.com/owner/repo");
  assert.equal(resources[0].url, "https://github.com/owner/repo");
});

test("local fallback auto-connects gitlab repos per project", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const firstProject = await api.createProject({ name: "Access" });
  const secondProject = await api.createProject({ name: "Portal" });
  const parsed = {
    kind: "merge_request",
    provider: "gitlab",
    externalId: "group/app!12",
    url: "https://gitlab.example.org/group/app/-/merge_requests/12",
    title: "Review merge request",
    repoUrl: "https://gitlab.example.org/group/app",
  };
  await api.createTaskFromInput({
    input: "Review merge request",
    parsed,
    projectId: firstProject.id,
  });
  await api.createTaskFromInput({
    input: "Review issue",
    parsed: {
      ...parsed,
      kind: "gitlab_issue",
      externalId: "group/app!14",
      url: "https://gitlab.example.org/group/app/-/issues/14",
      title: "Review issue",
    },
    projectId: firstProject.id,
  });
  await api.createTaskFromInput({
    input: "Review another merge request",
    parsed: {
      ...parsed,
      externalId: "group/app!13",
      url: "https://gitlab.example.org/group/app/-/merge_requests/13",
    },
    projectId: secondProject.id,
  });

  const firstResources = await api.listProjectResources({ projectId: firstProject.id });
  const secondResources = await api.listProjectResources({ projectId: secondProject.id });

  assert.equal(firstResources.length, 1);
  assert.equal(secondResources.length, 1);
  assert.equal(firstResources[0].kind, "gitlab_repo");
  assert.equal(secondResources[0].kind, "gitlab_repo");
  assert.equal(firstResources[0].externalId, "gitlab.example.org/group/app");
  assert.equal(secondResources[0].externalId, "gitlab.example.org/group/app");
  assert.notEqual(firstResources[0].id, secondResources[0].id);
});

test("local fallback preserves provider task status when update omits status", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const project = await api.createProject({ name: "Access" });
  const result = await api.createTaskFromInput({
    input: "Review pull request",
    parsed: {
      kind: "pull_request",
      provider: "github",
      externalId: "owner/repo#12",
      url: "https://github.com/owner/repo/pull/12",
      title: "Review pull request",
      repoUrl: "https://github.com/owner/repo",
    },
    projectId: project.id,
  });
  await api.updateTask({ id: result.task.id, status: "merged" });

  const updated = await api.updateTask({
    id: result.task.id,
    title: "Review pull request copy",
    body: "Updated body",
  });

  assert.equal(updated.status, "merged");
  assert.equal(updated.sourceProvider, "github");
  assert.equal(updated.sourceKind, "pull_request");
});

test("local fallback deletes tasks with links and relations", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const project = await api.createProject({ name: "Access" });
  const parent = await api.createTaskFromInput({
    input: "Review onboarding",
    parsed: {
      kind: "text",
      provider: null,
      externalId: null,
      url: null,
      title: "Review onboarding",
      repoUrl: null,
    },
    projectId: project.id,
  });
  const child = await api.createTaskFromInput({
    input: "Update docs",
    parsed: {
      kind: "text",
      provider: null,
      externalId: null,
      url: null,
      title: "Update docs",
      repoUrl: null,
    },
    projectId: project.id,
  });

  await api.linkTaskResource({
    taskId: parent.task.id,
    provider: "trello",
    kind: "trello_card",
    externalId: "card123",
    url: "https://trello.com/c/card123/review",
  });
  await api.saveTaskRelation({
    sourceTaskId: parent.task.id,
    targetTaskId: child.task.id,
    relationType: "related",
  });

  await api.deleteTask({ id: parent.task.id });

  assert.deepEqual(
    (await api.listTasks({ projectId: project.id })).map((task) => task.id),
    [child.task.id],
  );
  assert.equal((await api.listTaskLinks({ taskId: parent.task.id })).length, 0);
  assert.equal((await api.listTaskRelations({ taskId: child.task.id })).length, 0);
});

test("local fallback persists review drafts and removes them with the task", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const project = await api.createProject({ name: "Review" });
  const result = await api.createTaskFromInput({
    input: "Review PR",
    parsed: { kind: "text", provider: null, externalId: null, url: null, title: "Review PR", repoUrl: null },
    projectId: project.id,
  });
  const summary = await api.saveReviewCommentDraft({
    taskId: result.task.id,
    kind: "overall",
    body: "Please address the inline notes.",
  });
  const updated = await api.saveReviewCommentDraft({
    taskId: result.task.id,
    kind: "overall",
    body: "Updated summary.",
  });
  assert.equal(updated.id, summary.id);
  const inline = await api.saveReviewCommentDraft({
    taskId: result.task.id,
    kind: "inline",
    body: "Rename this variable.",
    path: "src/app.js",
    oldPath: "src/app.js",
    newPath: "src/app.js",
    startNewLine: 10,
    startSide: "RIGHT",
    newLine: 12,
    side: "RIGHT",
    headSha: "abc123",
  });
  assert.equal(inline.startNewLine, 10);
  assert.equal(inline.startSide, "RIGHT");
  assert.equal((await api.listReviewCommentDrafts({ taskId: result.task.id })).length, 2);

  await api.deleteTask({ id: result.task.id });
  assert.deepEqual(await api.listReviewCommentDrafts({ taskId: result.task.id }), []);
  await assert.rejects(() => api.submitReviewComments({ taskId: result.task.id }), /desktop app/);
});

test("local fallback creates task relations and rejects duplicates/self-relations", async () => {
  let stored = "";
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => {
      stored = value;
    },
  };

  const project = await api.createProject({ name: "Access", icon: "FolderKanban" });
  const parent = await api.createTaskFromInput({
    input: "Review onboarding",
    parsed: {
      kind: "text",
      provider: null,
      externalId: null,
      url: null,
      title: "Review onboarding",
      repoUrl: null,
    },
    projectId: project.id,
  });
  const child = await api.createTaskFromInput({
    input: "Update docs",
    parsed: {
      kind: "text",
      provider: null,
      externalId: null,
      url: null,
      title: "Update docs",
      repoUrl: null,
    },
    projectId: project.id,
  });

  await api.linkTaskResource({
    taskId: parent.task.id,
    provider: "trello",
    kind: "trello_card",
    externalId: "card123",
    url: "https://trello.com/c/card123/review",
    files: [
      {
        id: "attachment_1",
        name: "Design spec.pdf",
        url: "https://trello.com/1/cards/card123/attachments/attachment_1/download/spec.pdf",
        source: "trello",
        contentType: "application/pdf",
        bytes: 2048,
        createdAt: "2026-07-09T10:00:00.000Z",
      },
    ],
    comments: [
      {
        id: "trello:comment-1",
        kind: "comment",
        author: "Alice",
        body: "Looks good",
        createdAt: "2026-07-09T11:00:00.000Z",
        updatedAt: null,
        url: "https://trello.com/c/card123/review#comment-comment-1",
      },
    ],
    labels: [
      { name: " Bug ", color: "#EB5A46" },
      { name: "Bug", color: "#000000" },
      { name: "Needs review", color: "not-a-color" },
    ],
  });
  const trelloLinks = await api.listTaskLinks({ taskId: parent.task.id });
  assert.equal(trelloLinks[0].files.length, 1);
  assert.equal(trelloLinks[0].files[0].name, "Design spec.pdf");
  assert.equal(trelloLinks[0].files[0].source, "trello");
  assert.equal(trelloLinks[0].comments.length, 1);
  assert.equal(trelloLinks[0].comments[0].author, "Alice");
  assert.deepEqual(trelloLinks[0].labels, [
    { name: "Bug", color: "#eb5a46" },
    { name: "Needs review", color: null },
  ]);

  await api.linkTaskResource({
    taskId: parent.task.id,
    provider: "github",
    kind: "github_issue",
    externalId: "owner/repo#12",
    url: "https://github.com/owner/repo/issues/12",
  });
  const links = await api.listTaskLinks({ taskId: parent.task.id });
  assert.equal(links.length, 1);
  assert.equal(links[0].kind, "github_issue");
  assert.deepEqual(links[0].files, []);
  assert.deepEqual(links[0].comments, []);
  assert.deepEqual(links[0].labels, []);

  const relation = await api.saveTaskRelation({
    sourceTaskId: parent.task.id,
    targetTaskId: child.task.id,
    relationType: "sub_task",
  });
  const duplicate = await api.saveTaskRelation({
    sourceTaskId: parent.task.id,
    targetTaskId: child.task.id,
    relationType: "sub_task",
  });

  assert.equal(relation.id, duplicate.id);
  assert.equal(relation.relatedTask.id, child.task.id);
  const relations = await api.listTaskRelations({ taskId: parent.task.id });
  assert.equal(relations.length, 1);
  assert.equal(relations[0].relatedTask.title, "Update docs");

  const updated = await api.saveTaskRelation({
    id: relation.id,
    sourceTaskId: parent.task.id,
    targetTaskId: child.task.id,
    relationType: "related",
  });
  assert.equal(updated.id, relation.id);
  assert.equal(updated.relationType, "related");

  await assert.rejects(
    () =>
      api.saveTaskRelation({
        sourceTaskId: parent.task.id,
        targetTaskId: parent.task.id,
        relationType: "related",
      }),
    /itself/,
  );
});

test("feature toggles persist independently and preserve terminal configuration", async () => {
  let stored = "";
  global.localStorage = { getItem: () => stored, setItem: (_key, value) => { stored = value; } };
  const terminal = await api.listTerminalSettings();
  await api.saveTerminalSettings({ ...terminal, enabled: false });
  assert.equal((await api.listTerminalSettings()).enabled, false);
  await api.saveTerminalSettings({ ...terminal, enabled: true });
  assert.deepEqual(await api.listTerminalSettings(), terminal);
  await api.saveAiSessionSettings({ enabled: false, codexCli: false });
  assert.equal((await api.listAiSessionSettings()).enabled, false);
  assert.equal((await api.listCommandSettings()).reviewEnabled, true);
  assert.deepEqual(await api.detectAiSources(), []);
  assert.deepEqual(await api.listActivitySettings(), { enabled: true });
  await api.saveActivitySettings({ enabled: false });
  assert.deepEqual(await api.listActivitySettings(), { enabled: false });
  assert.equal((await api.listAiSessionSettings()).codexCli, false);
});

test("authored requests stay separate from review requests and exclude closed or merged work", async () => {
  const repository = {
    provider: "github",
    connectionId: "connection_1",
    sourceId: "acme/app",
    sourceName: "acme/app",
  };
  let stored = JSON.stringify({
    smartInboxProviderItems: [
      { ...repository, externalId: "review", title: "Review" },
      { ...repository, externalId: "open", title: "Open", authored: true, state: "open" },
      { ...repository, externalId: "closed", title: "Closed", authored: true, state: "closed" },
      { ...repository, externalId: "merged", title: "Merged", authored: true, state: "merged" },
    ],
  });
  global.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; },
  };

  const work = await api.listSmartInboxProviderItems({ provider: "github", authored: true });
  assert.deepEqual(work.items.map(({ title }) => title), ["Open"]);
  const reviews = await api.listSmartInboxProviderItems({ provider: "github" });
  assert.deepEqual(reviews.items.map(({ title }) => title), ["Review"]);
});
