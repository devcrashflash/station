import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { createFileSearchPreviewLoader, fileSearchIcons } from "@/lib/fileSearchVisuals";

const loadPreview = createFileSearchPreviewLoader((path) => api.fileSearchThumbnail({ path }));

export function FileSearchFileIcon({ entry, compact = false }) {
  const source = entry.iconSource || fileSearchIcons.peek(entry);
  const [failed, setFailed] = useState(null);
  const size = compact ? 12 : 32;
  return <span className={`inline-flex shrink-0 items-center justify-center overflow-hidden ${compact ? "size-3" : "size-8"}`} aria-hidden="true" data-slot="native-file-icon">
    {source && source !== failed && <img src={source} alt="" width={size} height={size} draggable={false} className="block size-full max-h-full max-w-full object-contain" onError={() => setFailed(source)} />}
  </span>;
}

export function FileSearchImagePreview({ entry }) {
  const element = useRef(null);
  const [preview, setPreview] = useState(null);
  const source = preview?.path === entry.path ? preview.source : null;
  useEffect(() => {
    let canceled = false;
    let requested = false;
    setPreview(null);
    const load = () => {
      if (requested) return;
      requested = true;
      loadPreview(entry.path, () => canceled).then(async (source) => {
        if (!source || canceled) return;
        // Keep the native icon visible until the thumbnail is ready to paint.
        const image = new Image();
        image.src = source;
        await image.decode();
        if (!canceled) setPreview({ path: entry.path, source });
      }).catch(() => {});
    };
    if (typeof IntersectionObserver === "undefined") { load(); return () => { canceled = true; }; }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) { observer.disconnect(); load(); }
    }, { rootMargin: "100px" });
    observer.observe(element.current);
    return () => { canceled = true; observer.disconnect(); };
  }, [entry.path]);
  return <span ref={element} className="inline-flex size-8 shrink-0 items-center justify-center overflow-hidden" aria-hidden="true" data-slot="file-image-preview">
    {source
      ? <img src={source} alt="" width={32} height={32} draggable={false} className="block size-full max-h-full max-w-full object-contain" onError={() => setPreview(null)} />
      : <FileSearchFileIcon entry={entry} />}
  </span>;
}
