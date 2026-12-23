import { CheckCircle2 } from "lucide-react";

import { EmptyState } from "@/components/common/EmptyState";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  isProviderBackedTask,
  isTaskDone,
  taskStatusBadgeLabel,
  taskStatusBadgeStyle,
} from "@/lib/taskStatus";
import { cn } from "@/lib/utils";
import { selectableActivationProps } from "@/lib/selectableActivation";

export function TaskList({
  tasks,
  onOpenTask,
  onUpdateTask,
  readonly = false,
  emptyText = "No tasks yet.",
}) {
  if (!tasks.length) {
    return <EmptyState text={emptyText} />;
  }

  return (
    <div className="flex flex-col gap-2">
      {tasks.map((task) => (
        <TaskRow
          key={task.id}
          task={task}
          onOpenTask={onOpenTask}
          onUpdateTask={onUpdateTask}
          readonly={readonly}
        />
      ))}
    </div>
  );
}

export function TaskRow({ task, onOpenTask, onUpdateTask, readonly = false, actions, openLabel = "Open task detail" }) {
  const isProviderBacked = isProviderBackedTask(task);
  const isDone = isTaskDone(task);
  const statusBadgeLabel = taskStatusBadgeLabel(task);
  const statusBadgeStyle = taskStatusBadgeStyle(task);
  const providerLabel = {
    github: "GitHub",
    gitlab: "GitLab",
    trello: "Trello",
    jira: "Jira",
  }[task.sourceProvider] || "Provider";
  return (
    <div className={cn("flex min-w-0 items-start gap-3 rounded-md border bg-card p-3", actions && "flex-wrap sm:flex-nowrap")}>
      {isProviderBacked ? (
        <span
          className={cn(
            "mt-0.5 flex h-5 w-11 shrink-0 items-center justify-center text-muted-foreground",
            isDone && "text-emerald-600 dark:text-emerald-400",
          )}
          role="img"
          aria-label={`${providerLabel} manages this task's completion status`}
          title={`Completion status is managed by ${providerLabel}`}
        >
          <CheckCircle2 className="size-5" />
        </span>
      ) : (
        <Button
          className={cn(
            "mt-0.5 h-5 w-11 rounded-full p-0 text-muted-foreground hover:bg-transparent",
            isDone && "text-emerald-600 hover:text-emerald-700 dark:text-emerald-400 dark:hover:text-emerald-300",
          )}
          type="button"
          variant="ghost"
          size="icon"
          disabled={readonly}
          title={isDone ? "Mark open" : "Mark done"}
          onClick={(event) => {
            event.stopPropagation();
            onUpdateTask({
              id: task.id,
              status: isDone ? "open" : "done",
            });
          }}
        >
          <CheckCircle2 className="size-5" />
        </Button>
      )}
      <button
        {...selectableActivationProps}
        className="min-w-0 flex-1 text-left select-text"
        type="button"
        onClick={() => onOpenTask?.(task)}
        title={openLabel}
      >
        <p className={cn("truncate font-medium select-text cursor-text", isDone && "text-muted-foreground line-through")}>
          {task.title}
        </p>
        {task.sourceUrl && (
          <span className="mt-1 block min-w-0 max-w-full truncate text-xs text-blue-700 dark:text-blue-300">
            {task.sourceUrl}
          </span>
        )}
      </button>
      <Badge
        className={cn("max-w-24 shrink-0 justify-start", statusBadgeStyle && "border-transparent")}
        variant={statusBadgeStyle ? "outline" : "secondary"}
        style={statusBadgeStyle}
        title={statusBadgeLabel}
      >
        <span className="min-w-0 truncate">{statusBadgeLabel}</span>
      </Badge>
      {actions && (
        <div className="flex min-w-0 basis-full flex-wrap justify-end gap-2 sm:basis-auto">
          {actions}
        </div>
      )}
    </div>
  );
}
