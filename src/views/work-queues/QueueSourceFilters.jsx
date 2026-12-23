import { ListFilter } from "lucide-react";

import { Panel } from "@/components/common/Panel";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { providerLabels } from "@/lib/domain";
import { queueSourceKey } from "@/lib/workQueues";

const groupNames = {
  github: "GitHub repositories",
  gitlab: "GitLab repositories",
  jira: "Jira projects",
  trello: "Trello boards",
};

export function QueueSourceFilters({ groups, selectedKeys, creatorFilter, hasFilters, onToggle, onClear }) {
  const hasSources = groups.some(({ sources }) => sources.length);
  const hasError = groups.some(({ error }) => error);
  const isLoading = groups.some(({ loading }) => loading);
  const creators = creatorFilter?.options || [];

  return (
    <aside aria-label={creatorFilter ? "Review filters" : "Source filters"} className="min-w-0 lg:col-start-2 lg:row-start-1 lg:row-span-2">
      <Panel
        title={creatorFilter ? "Filters" : "Filter by source"}
        icon={ListFilter}
        headerAction={(
          <Button type="button" size="sm" variant="ghost" className={hasFilters ? undefined : "invisible"} disabled={!hasFilters} onClick={onClear}>
            Clear
          </Button>
        )}
      >
        <div className="grid min-w-0 grid-cols-1 gap-4">
          {!hasSources && !hasError && !creators.length && (
            <p className="text-sm text-muted-foreground">{isLoading ? "Loading sources…" : "No filters with matching results."}</p>
          )}
          {creators.length > 0 && (
            <fieldset className="grid min-w-0 grid-cols-1 gap-2">
              <legend className="mb-2 text-sm font-medium">Creator</legend>
              {creators.map(({ key, name, provider }) => (
                <FilterOption
                  key={key}
                  label={name}
                  detail={creators.some((other) => other.key !== key && other.name.toLowerCase() === name.toLowerCase()) ? providerLabels[provider] : undefined}
                  checked={creatorFilter.selectedKeys.includes(key)}
                  onToggle={(checked) => creatorFilter.onToggle(key, checked)}
                />
              ))}
            </fieldset>
          )}
          {groups.map(({ provider, sources, error }) => (
            (sources.length > 0 || error) && (
              <fieldset key={provider} className="grid min-w-0 grid-cols-1 gap-2">
                <legend className="mb-2 text-sm font-medium">{groupNames[provider]}</legend>
                {error && <p className="text-xs text-destructive" role="status">Could not load {providerLabels[provider]} sources. {error}</p>}
                {sources.map((source) => {
                  const key = queueSourceKey(source);
                  return (
                    <FilterOption
                      key={key}
                      label={source.sourceName}
                      detail={sources.some((other) => other !== source && other.sourceName === source.sourceName) ? source.connectionName : undefined}
                      checked={selectedKeys.includes(key)}
                      onToggle={(checked) => onToggle(key, checked)}
                    />
                  );
                })}
              </fieldset>
            )
          ))}
        </div>
      </Panel>
    </aside>
  );
}

function FilterOption({ label, detail, checked, onToggle }) {
  return (
    <label className="flex items-start gap-2">
      <Checkbox className="mt-0.5" checked={checked} onCheckedChange={(value) => onToggle(value === true)} />
      <span className="min-w-0 flex-1 text-sm">
        <span className="block truncate" title={label}>{label}</span>
        {detail && <span className="block truncate text-xs text-muted-foreground" title={detail}>{detail}</span>}
      </span>
    </label>
  );
}
