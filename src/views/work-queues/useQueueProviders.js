import { useCallback, useEffect, useRef, useState } from "react";

import { api } from "@/lib/api";
import { providerLabels } from "@/lib/domain";
import { ASSIGNMENT_PROVIDERS, REVIEW_PROVIDERS } from "@/lib/workQueues";

export function useQueueProviders(queue) {
  const [results, setResults] = useState({});
  const [authoredResults, setAuthoredResults] = useState({});
  const pending = useRef(new Map());

  const loadProvider = useCallback((provider, sync, authored = false) => {
    const cacheKey = authored ? `authored:${provider}` : provider;
    const setProviderResults = authored ? setAuthoredResults : setResults;
    const existing = pending.current.get(cacheKey);
    if (existing) {
      // A cached read can be shared, but it does not fulfill a refresh.
      if (sync && !existing.sync) return existing.promise.then(() => loadProvider(provider, true, authored));
      return existing.promise;
    }

    function saveResult(result, busy) {
      setProviderResults((current) => ({
        ...current,
        [provider]: { ...current[provider], ...result, busy },
      }));
    }

    function saveError(error, busy) {
      setProviderResults((current) => ({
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
          setProviderResults((current) => ({
            ...current,
            [provider]: { ...current[provider], sources, sourceError: "" },
          }));
        } catch (error) {
          setProviderResults((current) => ({
            ...current,
            [provider]: { ...current[provider], sourceError: error?.message || String(error) },
          }));
        }
      }

      try {
        saveResult(await api.listSmartInboxProviderItems({ ...payload, authored }), sync);
      } catch (error) {
        saveError(error, sync);
      }
      await loadSources();
      if (!sync) return;
      try {
        saveResult(await api.syncSmartInboxProviderItems({ ...payload, authored }), false);
      } catch (error) {
        saveError(error, false);
      }
      await loadSources();
    }

    setProviderResults((current) => ({
      ...current,
      [provider]: { ...current[provider], busy: true },
    }));
    const promise = run().finally(() => pending.current.delete(cacheKey));
    pending.current.set(cacheKey, { promise, sync });
    return promise;
  }, []);

  useEffect(() => {
    if (queue === "tasks") {
      for (const provider of ASSIGNMENT_PROVIDERS) loadProvider(provider, true);
      // Review membership is needed for deduplication. Use the existing cache here.
      for (const provider of REVIEW_PROVIDERS) loadProvider(provider, false);
    } else if (queue === "reviews" || queue === "work") {
      for (const provider of REVIEW_PROVIDERS) loadProvider(provider, true, queue === "work");
    }
  }, [queue, loadProvider]);

  const isWork = queue === "work";
  return {
    results: isWork ? authoredResults : results,
    loadProvider: (provider, sync) => loadProvider(provider, sync, isWork),
  };
}
