import { useState } from "react";
import { ExternalLink, Link2, Unlink2 } from "lucide-react";

import { EmptyState } from "@/components/common/EmptyState";
import { Modal } from "@/components/common/Modal";
import { Panel } from "@/components/common/Panel";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { providerLabels, resourceKinds } from "@/lib/domain";

const resourceKindLabels = new Map(resourceKinds.map((kind) => [kind.value, kind.label]));

export function ResourcesPanel({ resources }) {
  return (
    <Panel title="Connected resources" icon={Link2}>
      <div className="grid min-w-0 max-w-full gap-4 overflow-hidden">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-medium">Resources</p>
          <span className="text-xs text-muted-foreground">{resources.length} connected</span>
        </div>
        <ResourceList resources={resources} />
      </div>
    </Panel>
  );
}

export function ProjectConnectedResourcesEditor({ resources, projectName, onDisconnect }) {
  const [selectedResource, setSelectedResource] = useState(null);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [error, setError] = useState("");

  async function disconnect() {
    if (!selectedResource || isDisconnecting) return;
    setIsDisconnecting(true);
    setError("");
    try {
      await onDisconnect(selectedResource.id);
      setSelectedResource(null);
    } catch (disconnectError) {
      setError(disconnectError?.message || String(disconnectError));
    } finally {
      setIsDisconnecting(false);
    }
  }

  return (
    <>
      <ResourceList resources={resources} onSelectDisconnect={(resource) => {
        setError("");
        setSelectedResource(resource);
      }} />
      {selectedResource && (
        <Modal title="Disconnect resource" onClose={() => !isDisconnecting && setSelectedResource(null)}>
          <DialogDescription className="break-words [overflow-wrap:anywhere]">
            Remove {selectedResource.name} from {projectName}? Existing tasks and the external resource will be kept.
          </DialogDescription>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={isDisconnecting} onClick={() => setSelectedResource(null)}>Cancel</Button>
            <Button type="button" variant="destructive" disabled={isDisconnecting} onClick={disconnect}>
              {isDisconnecting ? "Disconnecting…" : "Disconnect"}
            </Button>
          </DialogFooter>
        </Modal>
      )}
    </>
  );
}

function ResourceList({ resources, onSelectDisconnect }) {
  if (!resources.length) return <EmptyState text="No resources connected." />;

  return (
    <div className="flex min-w-0 max-w-full flex-col gap-2 overflow-hidden">
      {resources.map((resource) => (
        <div key={resource.id} className="flex min-w-0 flex-wrap items-center gap-1 rounded-md border bg-card p-1">
          <a
            className="flex min-w-40 flex-1 items-center gap-2 rounded-sm p-2 transition-colors hover:bg-accent"
            href={resource.url}
            target="_blank"
            rel="noreferrer"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium" title={resource.name}>{resource.name}</p>
              <p className="truncate text-xs text-muted-foreground">
                {providerLabels[resource.provider] || resource.provider} · {resourceKindLabels.get(resource.kind) || resource.kind}
              </p>
              <p className="truncate text-xs text-blue-700 dark:text-blue-300" title={resource.url}>
                {resource.url}
              </p>
            </div>
            <ExternalLink className="size-4 shrink-0 text-muted-foreground" />
          </a>
          {onSelectDisconnect && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-label={`Disconnect ${resource.name}`}
              onClick={() => onSelectDisconnect(resource)}
            >
              <Unlink2 />
              Disconnect
            </Button>
          )}
        </div>
      ))}
    </div>
  );
}
