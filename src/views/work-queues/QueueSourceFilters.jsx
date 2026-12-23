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

export function QueueSourceFilters({ groups, selectedKeys, onToggle, onClear }) {
  const hasSources = groups.some(({ sources }) => sources.length);
  const hasError = groups.some(({ error }) => error);
  const isLoading = groups.some(({ loading }) => loading);

  return (
    <aside aria-label="Source filters" className="min-w-0 lg:col-start-2 lg:row-start-1 lg:row-span-2">
      <Panel
        title="Filter by source"
        icon={ListFilter}
        headerAction={(
          <Button type="button" size="sm" variant="ghost" className={selectedKeys.length ? undefined : "invisible"} disabled={!selectedKeys.length} onClick={onClear}>
            Clear
          </Button>
        )}
      >
        <div className="grid min-w-0 grid-cols-1 gap-4">
          {!hasSources && !hasError && (
            <p className="text-sm text-muted-foreground">{isLoading ? "Loading sources…" : "No sources with matching results."}</p>
          )}
          {groups.map(({ provider, sources, error }) => (
            (sources.length > 0 || error) && (
              <fieldset key={provider} className="grid min-w-0 grid-cols-1 gap-2">
                <legend className="mb-2 text-sm font-medium">{groupNames[provider]}</legend>
                {error && <p className="text-xs text-destructive" role="status">Could not load {providerLabels[provider]} sources. {error}</p>}
                {sources.map((source) => {
                  const key = queueSourceKey(source);
                  return (
                    <label key={key} className="flex items-start gap-2">
                      <Checkbox
                        className="mt-0.5"
                        checked={selectedKeys.includes(key)}
                        onCheckedChange={(checked) => onToggle(key, checked === true)}
                      />
                      <span className="min-w-0 flex-1 text-sm">
                        <span className="block truncate" title={source.sourceName}>{source.sourceName}</span>
                        {sources.some((other) => other !== source && other.sourceName === source.sourceName) && (
                          <span className="block truncate text-xs text-muted-foreground" title={source.connectionName}>{source.connectionName}</span>
                        )}
                      </span>
                    </label>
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
