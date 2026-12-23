import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, RefreshCw, Search } from "lucide-react";

import { EmptyState } from "@/components/common/EmptyState";
import { Modal } from "@/components/common/Modal";
import { SegmentedTabs } from "@/components/common/SegmentedTabs";
import { SidebarLayout } from "@/components/common/SidebarLayout";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { LocalResourcesPanel } from "@/features/resources/LocalResourcesPanel";
import {
  ProjectEditorDialog,
  ProjectSettingsPanel,
} from "@/features/projects/ProjectSettingsPanel";
import { ResourcesPanel } from "@/features/resources/ResourcesPanel";
import { TaskList, TaskRow } from "@/features/tasks/TaskList";
import { providerLabels } from "@/lib/domain";
import { isPrimarySearchShortcut, shortcutModifier } from "@/lib/keyboardShortcut";
import { filterProjectRequests } from "@/lib/queueProjects";
import { filterTasksByTitle, preserveTaskOrder } from "@/lib/taskSearch";
import { REVIEW_PROVIDERS, buildAuthoredRows, buildReviewRows, filterQueueRows } from "@/lib/workQueues";
import { QueueRowActions, openProviderItem } from "@/views/work-queues/QueueRow";

const projectTabs = [
  { id: "tasks", label: "Tasks" },
  { id: "work", label: "Work" },
  { id: "reviews", label: "Reviews" },
];

export function ProjectWorkspaceView({
  project,
  activeTab,
  onTabChange,
  providerResults,
  onRefreshProvider,
  onImportRequest,
  taskSearchFocusRequestKey = 0,
  tasks,
  resources,
  localResources,
  connections,
  projectConnectionIds,
  onRefresh,
  onUpdateProject,
  onUpdateProjectConnections,
  onDisconnectResource,
  onChooseLocalResourceDirectory,
  onSaveLocalResource,
  onDeleteLocalResource,
  onCreateTask,
  onUpdateTask,
  onOpenTask,
}) {
  const [isEditorOpen, setIsEditorOpen] = useState(false);
  const [creatingTaskFor, setCreatingTaskFor] = useState(null);
  const isNewTaskOpen = creatingTaskFor === project.id;
  const [taskSearchQuery, setTaskSearchQuery] = useState("");
  const taskSearchInputRef = useRef(null);
  const taskOrderRef = useRef({ projectId: null, taskIds: [] });
  const shortcutKey = shortcutModifier();
  const showTasks = activeTab === "tasks";
  const searchLabel = `Search ${activeTab}`;
  const orderedTasks = useMemo(() => {
    const previousTaskIds = taskOrderRef.current.projectId === project.id
      ? taskOrderRef.current.taskIds
      : [];
    const nextTasks = preserveTaskOrder(tasks, previousTaskIds);
    taskOrderRef.current = {
      projectId: project.id,
      taskIds: nextTasks.map((task) => task.id),
    };
    return nextTasks;
  }, [project.id, tasks]);
  const visibleTasks = useMemo(
    () => filterTasksByTitle(orderedTasks, taskSearchQuery),
    [orderedTasks, taskSearchQuery],
  );
  const projectRequests = useMemo(() => {
    if (showTasks) return [];
    const items = REVIEW_PROVIDERS.flatMap((provider) => providerResults[provider]?.items || []);
    const rows = activeTab === "work" ? buildAuthoredRows(items, [project]) : buildReviewRows(items, [project]);
    return filterProjectRequests(rows, project, resources);
  }, [activeTab, project, providerResults, resources, showTasks]);
  const visibleRequests = filterQueueRows(projectRequests, "all", taskSearchQuery);
  const requestWarnings = showTasks ? [] : REVIEW_PROVIDERS.flatMap((provider) => providerResults[provider]?.warnings || []);
  const isLoadingRequests = !showTasks && REVIEW_PROVIDERS.some(
    (provider) => !providerResults[provider] || providerResults[provider].busy,
  );

  useEffect(() => {
    setTaskSearchQuery("");
  }, [project.id, activeTab]);

  useEffect(() => {
    if (taskSearchFocusRequestKey <= 0) return undefined;

    const animationFrameId = window.requestAnimationFrame(() => {
      taskSearchInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(animationFrameId);
  }, [taskSearchFocusRequestKey]);

  useEffect(() => {
    if (isEditorOpen || isNewTaskOpen) return undefined;

    function handleKeyDown(event) {
      if (!isPrimarySearchShortcut(event)) return;
      event.preventDefault();
      taskSearchInputRef.current?.focus();
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isEditorOpen, isNewTaskOpen]);

  return (
    <>
      <SidebarLayout>
        <section className="flex min-w-0 flex-col gap-3" aria-label="Project tasks">
          <SegmentedTabs tabs={projectTabs} value={activeTab} onValueChange={onTabChange} ariaLabel="Project tasks and requests" />
          <div className="flex items-center gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={taskSearchInputRef}
                className="pl-9 pr-16"
                type="search"
                value={taskSearchQuery}
                placeholder={searchLabel}
                aria-label={searchLabel}
                onChange={(event) => setTaskSearchQuery(event.target.value)}
              />
              <Kbd className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2">{shortcutKey} F</Kbd>
            </div>
            {showTasks ? (
              <Button type="button" onClick={() => setCreatingTaskFor(project.id)}>
                <Plus />
                New task
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={`Refresh project ${activeTab}`}
                title={`Refresh project ${activeTab}`}
                disabled={isLoadingRequests}
                onClick={() => REVIEW_PROVIDERS.forEach(onRefreshProvider)}
              >
                <RefreshCw className={isLoadingRequests ? "animate-spin" : undefined} />
              </Button>
            )}
          </div>
          {showTasks ? (
            <TaskList
              tasks={visibleTasks}
              onOpenTask={onOpenTask}
              onUpdateTask={onUpdateTask}
              emptyText={tasks.length ? "No tasks match your search." : "No tasks yet."}
            />
          ) : (
            <>
              {requestWarnings.map((warning) => (
                <p key={`${warning.provider}:${warning.connectionId || warning.connectionName}:${warning.message}`} className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" role="status">
                  {warning.connectionName}: {warning.message}
                </p>
              ))}
              {visibleRequests.length > 0 ? (
                <div className="flex flex-col gap-2">
                  {visibleRequests.map((row) => (
                    <ProjectRequestRow key={row.key} row={row} onOpenTask={onOpenTask} onImportItem={onImportRequest} />
                  ))}
                </div>
              ) : (
                <EmptyState text={isLoadingRequests
                  ? "Loading…"
                  : taskSearchQuery.trim() ? "No requests match your search." : "No matching requests for this project."} />
              )}
            </>
          )}
        </section>

        <aside className="flex min-w-0 flex-col gap-6" aria-label="Project sidebar">
          <ProjectSettingsPanel
            project={project}
            connections={connections}
            projectConnectionIds={projectConnectionIds}
            onEdit={() => setIsEditorOpen(true)}
          />
          <ResourcesPanel resources={resources} />
          <LocalResourcesPanel localResources={localResources} />
          <Button type="button" variant="outline" onClick={onRefresh}>
            Refresh project
          </Button>
        </aside>
      </SidebarLayout>

      {isNewTaskOpen && (
        <NewTaskDialog onClose={() => setCreatingTaskFor(null)} onCreate={onCreateTask} />
      )}

      {isEditorOpen && (
        <ProjectEditorDialog
          key={project.id}
          project={project}
          connections={connections}
          projectConnectionIds={projectConnectionIds}
          localResources={localResources}
          resources={resources}
          onClose={() => setIsEditorOpen(false)}
          onUpdateProject={onUpdateProject}
          onUpdateProjectConnections={onUpdateProjectConnections}
          onChooseLocalResourceDirectory={onChooseLocalResourceDirectory}
          onSaveLocalResource={onSaveLocalResource}
          onDeleteLocalResource={onDeleteLocalResource}
          onDisconnectResource={onDisconnectResource}
        />
      )}
    </>
  );
}

function ProjectRequestRow({ row, onOpenTask, onImportItem }) {
  const { item, task: linkedTask, source, title, url } = row;
  const task = {
    title,
    sourceUrl: url,
    sourceProvider: source,
    sourceKind: source === "gitlab" ? "merge_request" : "pull_request",
    status: item.state || linkedTask?.status || "open",
  };
  const openRequest = () => {
    if (linkedTask) onOpenTask(linkedTask);
    else if (url) openProviderItem(url);
  };

  return (
    <TaskRow
      task={task}
      readonly
      onOpenTask={openRequest}
      openLabel={linkedTask ? "Open task detail" : `Open in ${providerLabels[source]}`}
      actions={(url || linkedTask) && <QueueRowActions row={row} onOpenTask={onOpenTask} onImportItem={onImportItem} />}
    />
  );
}

function NewTaskDialog({ onClose, onCreate }) {
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState("");

  async function submit(event) {
    event.preventDefault();
    if (isSaving || !title.trim()) return;
    setIsSaving(true);
    setError("");
    try {
      await onCreate(title.trim(), body.trim());
      onClose();
    } catch (saveError) {
      setError(saveError?.message || String(saveError));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Modal title="New task" onClose={() => !isSaving && onClose()}>
      <form className="grid gap-3" onSubmit={submit}>
        <Label htmlFor="new-task-title">Title</Label>
        <Input id="new-task-title" value={title} required readOnly={isSaving} onChange={(event) => setTitle(event.target.value)} />
        <Label htmlFor="new-task-description">Description</Label>
        <Textarea id="new-task-description" value={body} readOnly={isSaving} onChange={(event) => setBody(event.target.value)} />
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={isSaving} onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={isSaving || !title.trim()}>{isSaving ? "Creating…" : "Create task"}</Button>
        </DialogFooter>
      </form>
    </Modal>
  );
}
