import { useEffect, useRef, useState } from "react";
import { File, Folder } from "lucide-react";
import { api } from "@/lib/api";
import { createFileSearchPreviewLoader, fileSearchIcons, observeFileSearchVisual } from "@/lib/fileSearchVisuals";

const loadPreview = createFileSearchPreviewLoader((path) => api.fileSearchThumbnail({ path }));

export function FileSearchFileIcon({ entry, compact = false }) {
  const element = useRef(null);
  const [, refresh] = useState(0);
  const source = entry.iconSource || fileSearchIcons.peek(entry);
  const [failed, setFailed] = useState(null);
  useEffect(() => {
    if (entry.iconSource) return;
    if (fileSearchIcons.peek(entry)) {
      // Another visible row may have filled the cache after this render.
      if (!source) refresh(version => version + 1);
      return;
    }
    let canceled = false;
    let unsubscribe;
    const stopObserving = observeFileSearchVisual(element.current, () => {
      unsubscribe = fileSearchIcons.subscribe(entry, () => refresh(version => version + 1));
      if (fileSearchIcons.peek(entry)) refresh(version => version + 1);
      void fileSearchIcons.prime([entry], { canceled: () => canceled });
    });
    return () => { canceled = true; stopObserving(); unsubscribe?.(); };
  }, [entry.path, entry.name, entry.iconKey, entry.iconSource, entry.isDirectory]);
  const size = compact ? 12 : 32;
  const Fallback = entry.isDirectory ? Folder : File;
  return <span ref={element} className={`inline-flex shrink-0 items-center justify-center overflow-hidden ${compact ? "size-3" : "size-8"}`} aria-hidden="true" data-slot="native-file-icon">
    {source && source !== failed
      ? <img src={source} alt="" width={size} height={size} draggable={false} className="block size-full max-h-full max-w-full object-contain" onError={() => setFailed(source)} />
      : <Fallback className="size-full text-muted-foreground" />}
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
    const stopObserving = observeFileSearchVisual(element.current, load);
    return () => { canceled = true; stopObserving(); };
  }, [entry.path]);
  return <span ref={element} className="inline-flex size-8 shrink-0 items-center justify-center overflow-hidden" aria-hidden="true" data-slot="file-image-preview">
    {source
      ? <img src={source} alt="" width={32} height={32} draggable={false} className="block size-full max-h-full max-w-full object-contain" onError={() => setPreview(null)} />
      : <FileSearchFileIcon entry={entry} />}
  </span>;
}
