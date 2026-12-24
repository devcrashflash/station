import { getProjectInitial, normalizeProjectColor } from "@/lib/projectAvatar";
import { cn } from "@/lib/utils";

export function QueueProjectIcon({ project, fallback: Icon, className }) {
  return (
    <span
      className={cn("grid size-9 shrink-0 place-items-center rounded-md bg-muted/50", project && "text-sm font-semibold text-white", className)}
      style={project ? { backgroundColor: normalizeProjectColor(project.color) } : undefined}
      title={project?.name}
      aria-label={project ? `Project: ${project.name}` : undefined}
    >
      {project ? getProjectInitial(project.name) : <Icon className="size-4 text-muted-foreground" />}
    </span>
  );
}
