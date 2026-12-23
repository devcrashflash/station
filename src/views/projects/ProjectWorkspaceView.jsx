import { useEffect, useMemo, useRef, useState } from "react";
import { ClipboardList, Plus, Search } from "lucide-react";

import { Modal } from "@/components/common/Modal";
import { Panel } from "@/components/common/Panel";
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
import { TaskList } from "@/features/tasks/TaskList";
import { isPrimarySearchShortcut, shortcutModifier } from "@/lib/keyboardShortcut";
import { filterTasksByTitle, preserveTaskOrder } from "@/lib/taskSearch";

export function ProjectWorkspaceView({
  project,
  taskSearchFocusRequestKey = 0,
  tasks,
  resources,
  localResources,
  connections,
  projectConnectionIds,
  onRefresh,
  onUpdateProject,
  onUpdateProjectConnections,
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

  useEffect(() => {
    setTaskSearchQuery("");
  }, [project.id]);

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
      <div className="grid flex-1 gap-6 overflow-y-auto p-6 [scrollbar-gutter:stable] xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="flex min-w-0 flex-col gap-6">
          <Panel
            title="Tasks"
            icon={ClipboardList}
            headerAction={(
              <Button type="button" size="sm" onClick={() => setCreatingTaskFor(project.id)}>
                <Plus />
                New task
              </Button>
            )}
          >
            <div className="relative mb-3">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={taskSearchInputRef}
                className="pl-9 pr-16"
                type="search"
                value={taskSearchQuery}
                placeholder="Search tasks"
                aria-label="Search tasks"
                onChange={(event) => setTaskSearchQuery(event.target.value)}
              />
              <Kbd className="absolute right-3 top-1/2 -translate-y-1/2">{shortcutKey} F</Kbd>
            </div>
            <TaskList
              tasks={visibleTasks}
              onOpenTask={onOpenTask}
              onUpdateTask={onUpdateTask}
              emptyText={tasks.length ? "No tasks match your search." : "No tasks yet."}
            />
          </Panel>
        </div>

        <div className="flex min-w-0 flex-col gap-6">
          <ProjectSettingsPanel
            project={project}
            connections={connections}
            projectConnectionIds={projectConnectionIds}
            onEdit={() => setIsEditorOpen(true)}
          />
          <ResourcesPanel
            resources={resources}
          />
          <LocalResourcesPanel localResources={localResources} />
          <Button type="button" variant="outline" onClick={onRefresh}>
            Refresh project
          </Button>
        </div>
      </div>

      {isNewTaskOpen && (
        <NewTaskDialog onClose={() => setCreatingTaskFor(null)} onCreate={onCreateTask} />
      )}

      {isEditorOpen && (
        <ProjectEditorDialog
          project={project}
          connections={connections}
          projectConnectionIds={projectConnectionIds}
          localResources={localResources}
          onClose={() => setIsEditorOpen(false)}
          onUpdateProject={onUpdateProject}
          onUpdateProjectConnections={onUpdateProjectConnections}
          onChooseLocalResourceDirectory={onChooseLocalResourceDirectory}
          onSaveLocalResource={onSaveLocalResource}
          onDeleteLocalResource={onDeleteLocalResource}
        />
      )}
    </>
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
