import { cn } from "@/lib/utils";

export function SidebarLayout({ children, className }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6 [scrollbar-gutter:stable]">
      <div className={cn("grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_360px]", className)}>
        {children}
      </div>
    </div>
  );
}
