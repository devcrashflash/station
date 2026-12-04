import { listen } from "@tauri-apps/api/event";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";

export function useDetectedAiSources() {
  const [sources, setSources] = useState([]);
  useEffect(() => {
    let disposed = false;
    async function detect() {
      try {
        const next = await api.detectAiSources();
        if (!disposed) setSources(next);
      } catch (error) {
        console.error("Could not detect AI installations", error);
      }
    }
    void detect();
    window.addEventListener("focus", detect);
    return () => {
      disposed = true;
      window.removeEventListener("focus", detect);
    };
  }, []);
  return sources;
}

export function useAiSessionsEnabled() {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let disposed = false;
    let unlisten;
    async function refresh() {
      try {
        const settings = await api.listAiSessionSettings();
        if (!disposed) setEnabled(settings.enabled !== false);
      } catch (error) { console.error(error); }
    }
    if (window.__TAURI_INTERNALS__) {
      listen("ai-session-settings-changed", ({ payload }) => {
        if (!disposed) setEnabled(payload.enabled !== false);
      }).then((cleanup) => {
        if (disposed) cleanup(); else unlisten = cleanup;
      }).catch(console.error);
    }
    void refresh();
    window.addEventListener("focus", refresh);
    return () => { disposed = true; unlisten?.(); window.removeEventListener("focus", refresh); };
  }, []);
  return enabled;
}
