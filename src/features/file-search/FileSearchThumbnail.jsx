import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";

const pending = [];
const cache = new Map();
let active = 0;

function pump() {
  while (active < 2 && pending.length) {
    const { path, resolve, canceled } = pending.shift();
    if (canceled()) { resolve(null); continue; }
    active += 1;
    Promise.resolve().then(() => api.fileSearchThumbnail({ path }))
      .then((source) => {
        cache.set(path, { source, at: Date.now() });
        if (cache.size > 64) cache.delete(cache.keys().next().value);
        resolve(source);
      }, () => resolve(null))
      .finally(() => { active -= 1; pump(); });
  }
}

function thumbnail(path, canceled) {
  const cached = cache.get(path);
  if (cached && Date.now() - cached.at < 30000) return Promise.resolve(cached.source);
  return new Promise((resolve) => { pending.push({ path, resolve, canceled }); pump(); });
}

export function FileSearchThumbnail({ entry, icon: Icon, onOpen }) {
  const element = useRef(null);
  const [source, setSource] = useState(null);
  useEffect(() => {
    let canceled = false;
    let requested = false;
    setSource(null);
    const load = () => {
      if (requested) return;
      requested = true;
      thumbnail(entry.path, () => canceled).then((source) => { if (!canceled) setSource(source); });
    };
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { observer.disconnect(); load(); }
    }, { rootMargin: "100px" });
    observer.observe(element.current);
    return () => { canceled = true; observer.disconnect(); };
  }, [entry.path]);
  return (
    <button ref={element} type="button" className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded border bg-muted/30 text-muted-foreground focus-visible:outline-ring" onClick={onOpen} aria-label={`Open image ${entry.name}`}>
      {source ? <img src={source} alt="" className="size-full object-contain" onError={() => setSource(null)} /> : <Icon className="size-4" aria-hidden="true" />}
    </button>
  );
}
