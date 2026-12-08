import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createFileSearchDragController, FILE_SEARCH_DRAG_ENDED_EVENT } from "@/lib/fileSearchDrag";

export function useFileSearchDrag(supported, onNotice, selection = {}) {
  const controller = useRef(null);
  const selected = useRef(selection);
  selected.current = selection;
  const notice = useRef(onNotice);
  notice.current = onNotice;
  useEffect(() => {
    if (!supported) return;
    const current = createFileSearchDragController(({ path, paths }) => {
      selected.current.onStart?.(path);
      return invoke("drag_search_file", { path, paths });
    }, {
      onError: (error) => notice.current?.(`Could not drag file: ${error?.message || String(error)}`),
      onEnd: () => selected.current.onEnd?.(),
    });
    let disposed = false;
    const unlisten = listen(FILE_SEARCH_DRAG_ENDED_EVENT, () => current.end()).then((cleanup) => {
      if (disposed) { cleanup(); return null; }
      // Do not start a drag until its completion listener is ready.
      controller.current = current;
      return cleanup;
    }).catch((error) => {
      if (!disposed) notice.current?.(`Could not enable file dragging: ${error?.message || String(error)}`);
      return null;
    });
    return () => {
      disposed = true;
      controller.current = null;
      current.dispose();
      unlisten.then((cleanup) => cleanup?.());
    };
  }, [supported]);

  return (entry) => supported ? {
    draggable: false,
    onPointerDown: (event) => {
      if (event.target.closest?.("[data-result-action]")) return;
      controller.current?.pointerDown(event, {
        path: entry.path,
        paths: selected.current.getPaths?.(entry) || [entry.path],
      });
    },
    onClickCapture: (event) => controller.current?.captureClick(event),
    onDragStart: (event) => event.preventDefault(),
  } : {};
}
