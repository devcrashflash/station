import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "@/lib/api";
import { providerLabels } from "@/lib/domain";
import { ASSIGNMENT_PROVIDERS, REVIEW_PROVIDERS } from "@/lib/workQueues";

export function useQueueProviders(queue) {
  const [results, setResults] = useState({});
  const pending = useRef(new Map());

  const loadProvider = useCallback((provider, sync) => {
    const existing = pending.current.get(provider);
    if (existing) {
      // A cached read can be shared, but it does not fulfill a refresh.
      if (sync && !existing.sync) return existing.promise.then(() => loadProvider(provider, true));
      return existing.promise;
    }

    function saveResult(result, busy) {
      setResults((current) => ({
        ...current,
        [provider]: { ...current[provider], ...result, busy },
      }));
    }

    function saveError(error, busy) {
      setResults((current) => ({
        ...current,
        [provider]: {
          ...current[provider],
          busy,
          warnings: [{
            provider,
            connectionName: providerLabels[provider],
            message: error?.message || String(error),
          }],
        },
      }));
    }

    async function run() {
      const payload = { provider };
      async function loadSources() {
        try {
          const sources = await api.listSmartInboxProviderSources(payload);
          setResults((current) => ({
            ...current,
            [provider]: { ...current[provider], sources, sourceError: "" },
          }));
        } catch (error) {
          setResults((current) => ({
            ...current,
            [provider]: { ...current[provider], sourceError: error?.message || String(error) },
          }));
        }
      }

      try {
        saveResult(await api.listSmartInboxProviderItems(payload), sync);
      } catch (error) {
        saveError(error, sync);
      }
      await loadSources();
      if (!sync) return;
      try {
        saveResult(await api.syncSmartInboxProviderItems(payload), false);
      } catch (error) {
        saveError(error, false);
      }
      await loadSources();
    }

    setResults((current) => ({
      ...current,
      [provider]: { ...current[provider], busy: true },
    }));
    const promise = run().finally(() => pending.current.delete(provider));
    pending.current.set(provider, { promise, sync });
    return promise;
  }, []);

  useEffect(() => {
    if (queue === "tasks") {
      for (const provider of ASSIGNMENT_PROVIDERS) loadProvider(provider, true);
      // Review membership is needed for deduplication. Use the existing cache here.
      for (const provider of REVIEW_PROVIDERS) loadProvider(provider, false);
    } else if (queue === "reviews") {
      for (const provider of REVIEW_PROVIDERS) loadProvider(provider, true);
    }
  }, [queue, loadProvider]);

  return { results, loadProvider };
}
