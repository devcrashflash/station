import { useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { createFileSearchDragController, FILE_SEARCH_DRAG_ENDED_EVENT } from "@/lib/fileSearchDrag";

export function useFileSearchDrag(supported, onNotice) {
  const controller = useRef(null);
  const notice = useRef(onNotice);
  notice.current = onNotice;
  useEffect(() => {
    if (!supported) return;
    const current = createFileSearchDragController((path) => invoke("drag_search_file", { path }), {
      onError: (error) => notice.current?.(`Could not drag file: ${error?.message || String(error)}`),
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

  return (entry) => supported && !entry.isDirectory ? {
    draggable: false,
    onPointerDown: (event) => controller.current?.pointerDown(event, entry.path),
    onClickCapture: (event) => controller.current?.captureClick(event),
    onDragStart: (event) => event.preventDefault(),
  } : {};
}
