import { FileText, Pencil, Plus, Trash2 } from "lucide-react";

import { QueueProjectIcon } from "@/features/projects/QueueProjectIcon";
import { useQueueProjects } from "@/features/projects/useQueueProjects";
import { EmptyState } from "@/components/common/EmptyState";
import { SidebarLayout } from "@/components/common/SidebarLayout";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { SmartInput } from "@/features/smart-input/SmartInput";
import { selectableActivationProps } from "@/lib/selectableActivation";
import { cn } from "@/lib/utils";

export function InboxView({
  projects,
  smartInboxTodos,
  smartInputFocusRequestKey,
  onSubmit,
  onFileDrop,
  onEditTodo,
  onOpenTodo,
  onDeleteTodo,
  calendarSidebar,
}) {
  const projectForEntry = useQueueProjects(projects, smartInboxTodos);
  const todos = [...smartInboxTodos].sort((a, b) => b.createdAt - a.createdAt);

  return (
    <SidebarLayout>
      <section className="flex min-w-0 flex-col gap-5">
        <SmartInput
          large
          placeholder="Capture a note, paste a link, or drop a file..."
          focusRequestKey={smartInputFocusRequestKey}
          onSubmit={onSubmit}
          onFileDrop={onFileDrop}
        />
        <SmartInboxTodoList
          projectForEntry={projectForEntry}
          todos={todos}
          onEditTodo={onEditTodo}
          onOpenTodo={onOpenTodo}
          onDeleteTodo={onDeleteTodo}
          emptyText="No captures to process."
        />
      </section>
      {calendarSidebar}
    </SidebarLayout>
  );
}

function SmartInboxTodoList({
  projectForEntry,
  todos = [],
  onEditTodo,
  onOpenTodo,
  onDeleteTodo,
  emptyText = "No todos yet.",
}) {
  if (todos.length === 0) return <EmptyState text={emptyText} />;

  return (
    <div className="flex flex-col gap-2">
      {todos.map((todo) => (
        <SmartInboxTodoItem
          key={todo.id}
          todo={todo}
          project={projectForEntry(todo)}
          onEditTodo={onEditTodo}
          onOpenTodo={onOpenTodo}
          onDeleteTodo={onDeleteTodo}
        />
      ))}
    </div>
  );
}

function SmartInboxTodoItem({ todo, project, onEditTodo, onOpenTodo, onDeleteTodo }) {
  const isMissing = todo.kind === "file" && todo.fileMissing;
  const canCreateTask = Boolean(onOpenTodo) && !isMissing;
  const subtitle = todoSubtitle(todo);

  return (
    <div
      className={cn(
        "grid min-w-0 max-w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-md border bg-card p-3 sm:grid-cols-[auto_minmax(0,1fr)_auto_auto]",
        isMissing && "border-destructive/30 bg-destructive/5",
      )}
    >
      <QueueProjectIcon project={project} fallback={FileText} className={cn("size-10 border", isMissing && !project && "text-destructive")} />
      <button
        {...selectableActivationProps}
        type="button"
        className="min-w-0 overflow-hidden text-left select-text"
        disabled={!onEditTodo}
        onClick={() => onEditTodo?.(todo)}
        title="Edit capture"
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="block max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-sm font-medium select-text cursor-text">{todo.title}</span>
          {isMissing && (
            <Badge variant="secondary" className="shrink-0 border border-destructive/30 bg-destructive/10 text-destructive">
              Missing
            </Badge>
          )}
        </span>
        {subtitle && (
          <span className="mt-1 block max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-xs text-muted-foreground">
            {subtitle}
          </span>
        )}
      </button>
      <Button
        type="button"
        size="sm"
        className="col-start-2 row-start-2 w-fit sm:col-start-auto sm:row-start-auto"
        onClick={() => onOpenTodo?.(todo)}
        disabled={!canCreateTask}
      >
        <Plus />
        Create task
      </Button>
      <span className="col-start-3 row-start-1 inline-flex items-center sm:col-start-auto sm:row-start-auto">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Edit capture"
              disabled={!onEditTodo}
              onClick={() => onEditTodo?.(todo)}
            >
              <Pencil />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Edit capture</TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Discard capture"
              disabled={!onDeleteTodo}
              onClick={() => onDeleteTodo?.(todo)}
            >
              <Trash2 />
            </Button>
          </TooltipTrigger>
          <TooltipContent>Discard capture</TooltipContent>
        </Tooltip>
      </span>
    </div>
  );
}

function todoSubtitle(todo) {
  if (todo.kind === "file" && todo.fileMissing) {
    return [todo.fileName, "File missing", todo.filePath].filter(Boolean).join(" · ");
  }
  if (todo.kind === "file") {
    return [todo.fileName, todo.filePath, todo.mimeType].filter(Boolean).join(" · ") || "File";
  }
  const text = todo.rawText?.trim() || "";
  return text.startsWith(todo.title) ? text.slice(todo.title.length).trim() : text;
}
