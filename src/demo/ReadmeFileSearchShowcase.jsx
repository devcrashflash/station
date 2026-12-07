import { useState } from "react";
import { AppShell } from "@/app/AppShell";
import { createReadmeDemoState } from "./readmeDemoState";
import { FileSearchView } from "@/views/files/FileSearchView";

const ROOT = "/Users/demo/Documents/Launchpad";
const CREATED = new Date("2026-12-01T09:00:00").getTime();
const MODIFIED = new Date("2026-12-07T10:30:00").getTime();

// Preloaded document icons keep this browser-only fixture independent of native
// icon services. The actual FileSearchView renders all controls and file rows.
function documentIcon(label, color) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="M7 2h12l7 7v21H7z" fill="#f8fafc" stroke="#94a3b8"/><path d="M19 2v7h7" fill="#e2e8f0" stroke="#94a3b8"/><rect x="3" y="16" width="26" height="11" rx="2" fill="${color}"/><text x="16" y="24" text-anchor="middle" font-family="Arial,sans-serif" font-size="7" font-weight="bold" fill="white">${label}</text></svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

const FILES = [
  ["launch-brief.md", "MD", "#475569"],
  ["launch-checklist.pdf", "PDF", "#dc2626"],
  ["Design/launch-cover.png", "PNG", "#2563eb"],
  ["Design/launch-logo.ai", "AI", "#ea580c"],
  ["Design/launch-palette.svg", "SVG", "#0891b2"],
  ["Video/launch-walkthrough.mov", "MOV", "#7c3aed"],
].map(([relative, label, color]) => ({
  path: `${ROOT}/${relative}`, name: relative.split("/").at(-1), isDirectory: false,
  createdAt: CREATED, modifiedAt: MODIFIED, iconSource: documentIcon(label, color),
}));
const FOLDERS = ["Design", "Notes", "Video"].map(name => ({
  path: `${ROOT}/${name}`, name, isDirectory: true,
  iconSource: `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><path d="M2 8h11l3 3h14v16H2z" fill="#60a5fa" stroke="#3b82f6"/></svg>')}`,
}));
const noop = () => {};
const PROJECTS = createReadmeDemoState(new Date("2026-12-07T09:00:00")).projects;

export function ReadmeFileSearchShowcase() {
  const [query, onQueryChange] = useState("launch");
  const [sortOrder, onSortOrderChange] = useState("auto");
  const [recursive, onRecursiveChange] = useState(true);
  const [showHidden, onShowHiddenChange] = useState(false);
  const [fileTypes, onFileTypesChange] = useState([]);
  const [dateRange, setDateRange] = useState({ from: "", to: "", field: "created" });
  const search = {
    query, onQueryChange, sortOrder, onSortOrderChange, recursive, onRecursiveChange,
    showHidden, onShowHiddenChange, fileTypes, onFileTypesChange, dateRange,
    onDateRangeChange: change => setDateRange(current => ({ ...current, ...change })),
    results: FILES.filter(entry => entry.name.includes(query.toLowerCase())),
    directory: { path: ROOT, home: "/Users/demo", parent: "/Users/demo/Documents", entries: [...FOLDERS, ...FILES.filter(entry => !entry.path.slice(ROOT.length + 1).includes("/"))] },
    supported: true, loading: false, searched: true, scannedCount: 48, skippedCount: 0,
    exclusions: ["vendor", "node_modules"], onSaveExclusions: noop, navigate: noop,
    onStopSearch: noop, onRetrySearch: noop, onRemoveItem: noop, onRenameItem: noop,
  };
  return <AppShell
    projects={PROJECTS} title="File Search" breadcrumbPage="File Search" isFileSearchSelected
    onShowFileSearch={noop} onSelectProject={noop} onShowProjectSwitcher={noop}
    onShowInbox={noop} onShowProject={noop} onAddProject={noop} onShowActivity={noop}
    onShowAgents={noop} onShowSettings={noop} onShowSmartInbox={noop} onClearNotice={noop}
  >
    <FileSearchView search={search} onNotice={noop} />
  </AppShell>;
}
