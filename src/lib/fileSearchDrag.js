export const FILE_SEARCH_DRAG_ENDED_EVENT = "file-search-drag-ended";
export const FILE_SEARCH_DRAG_THRESHOLD = 5;

// Keep native-drag state outside React renders so one physical gesture can
// start only one session, even while the IPC request is still in flight.
export function createFileSearchDragController(startDrag, { target = globalThis.window, onError = () => {}, onEnd = () => {} } = {}) {
  let gesture = null;
  let attempt = null;
  let suppressedSource = null;
  let disposed = false;

  function cancelGesture() {
    gesture = null;
    target.removeEventListener("pointermove", move);
    target.removeEventListener("pointerup", release);
    target.removeEventListener("pointercancel", cancelGesture);
    target.removeEventListener("blur", cancelGesture);
  }

  function release(event) {
    if (event.pointerId === gesture?.pointerId) cancelGesture();
  }

  function move(event) {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    if (!(event.buttons & 1)) { cancelGesture(); return; }
    if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < FILE_SEARCH_DRAG_THRESHOLD) return;
    const { path, source } = gesture;
    cancelGesture();
    suppressedSource = source;
    const currentAttempt = {};
    attempt = currentAttempt;
    try {
      Promise.resolve(startDrag(path)).then((started) => {
        // A quick drop can finish before the start response arrives.
        if (attempt === currentAttempt && !started) { attempt = null; onEnd(); }
      }, (error) => {
        if (disposed || attempt !== currentAttempt) return;
        attempt = null;
        onEnd();
        onError(error);
      });
    } catch (error) {
      attempt = null;
      onEnd();
      if (!disposed) onError(error);
    }
  }

  return {
    pointerDown(event, path) {
      if (disposed || attempt || event.button !== 0 || event.isPrimary === false
        || (event.pointerType && event.pointerType !== "mouse")) return;
      cancelGesture();
      suppressedSource = null;
      gesture = { path, source: event.currentTarget, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      target.addEventListener("pointermove", move);
      target.addEventListener("pointerup", release);
      target.addEventListener("pointercancel", cancelGesture);
      target.addEventListener("blur", cancelGesture);
    },
    captureClick(event) {
      // Keyboard activation has detail=0 and must remain usable after a drag.
      if (event.detail > 0 && event.currentTarget === suppressedSource) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    end() { attempt = null; cancelGesture(); onEnd(); },
    dispose() { disposed = true; attempt = null; suppressedSource = null; cancelGesture(); },
  };
}
