import { useEffect, useState } from "react";

import { EmptyState } from "@/components/common/EmptyState";
import { Modal } from "@/components/common/Modal";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogFooter } from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { providerLabels } from "@/lib/domain";

export function QueueSourceSettingsDialog({ provider, onClose, onSaved }) {
  const [sources, setSources] = useState([]);
  const [enabledByKey, setEnabledByKey] = useState({});
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    api.listSmartInboxProviderSources({ provider })
      .then((result) => {
        if (!active) return;
        setSources(result || []);
        setEnabledByKey(Object.fromEntries((result || []).map((source) => [sourceKey(source), source.enabled])));
      })
      .catch((loadError) => active && setError(loadError?.message || String(loadError)))
      .finally(() => active && setIsLoading(false));
    return () => { active = false; };
  }, [provider]);

  const groups = sources.reduce((result, source) => {
    const existing = result.find((group) => group.connectionId === source.connectionId);
    if (existing) existing.sources.push(source);
    else result.push({ connectionId: source.connectionId, connectionName: source.connectionName, sources: [source] });
    return result;
  }, []);

  async function save() {
    const changes = sources
      .filter((source) => enabledByKey[sourceKey(source)] !== source.enabled)
      .map((source) => ({
        connectionId: source.connectionId,
        sourceId: source.sourceId,
        enabled: enabledByKey[sourceKey(source)] === true,
      }));
    setIsSaving(true);
    setError("");
    try {
      await api.updateSmartInboxProviderSources({ provider, changes });
      await onSaved(provider);
      onClose();
    } catch (saveError) {
      setError(saveError?.message || String(saveError));
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Modal title={`${providerLabels[provider]} sources`} onClose={() => !isSaving && onClose()}>
      <p className="text-sm text-muted-foreground">
        New {provider === "trello" ? "boards" : provider === "jira" ? "projects" : "repositories"} are enabled automatically when discovered.
      </p>
      <div className="mt-4 grid max-h-[55vh] min-w-0 grid-cols-1 gap-4 overflow-y-auto">
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading sources…</p>
        ) : groups.length === 0 ? (
          <EmptyState text={`No ${provider === "trello" ? "boards" : provider === "jira" ? "projects" : "repositories"} discovered yet.`} />
        ) : groups.map((group) => (
          <section key={group.connectionId} className="grid min-w-0 grid-cols-1 gap-2">
            <h3 className="truncate text-sm font-medium" title={group.connectionName}>{group.connectionName}</h3>
            <div className="grid min-w-0 grid-cols-1 gap-1 rounded-md border p-2">
              {group.sources.map((source) => (
                <label key={sourceKey(source)} className="flex items-center gap-3 rounded-sm px-2 py-2 hover:bg-muted/50">
                  <Checkbox
                    checked={enabledByKey[sourceKey(source)] === true}
                    disabled={isSaving}
                    onCheckedChange={(checked) => setEnabledByKey((current) => ({
                      ...current,
                      [sourceKey(source)]: checked === true,
                    }))}
                  />
                  <span className="min-w-0 flex-1 truncate text-sm" title={source.sourceName}>{source.sourceName}</span>
                </label>
              ))}
            </div>
          </section>
        ))}
      </div>
      {error && <p className="mt-3 text-sm text-destructive">{error}</p>}
      <DialogFooter className="mt-5">
        <Button type="button" variant="outline" disabled={isSaving} onClick={onClose}>Cancel</Button>
        <Button type="button" disabled={isLoading || isSaving} onClick={save}>
          {isSaving ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </Modal>
  );
}

function sourceKey(source) {
  return `${source.connectionId}:${source.sourceId}`;
}
