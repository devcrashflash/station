import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { fileSearchVirtualLayout, fileSearchVirtualSegments } from "@/lib/fileSearchVirtual";

export function useFileSearchVirtual({ groups, collapsed, scrollArea, resultsList, pinned, scope }) {
  const sizes = useRef(new Map());
  const nodes = useRef(new Map());
  const callbacks = useRef(new Map());
  const observer = useRef(null);
  const frame = useRef(null);
  const pendingFocus = useRef(null);
  const anchor = useRef(null);
  const pendingAnchor = useRef(null);
  const controlledScroll = useRef(null);
  const [revision, setRevision] = useState(0);
  const [viewport, setViewport] = useState({ top: 0, bottom: 900, scrollTop: 0 });
  const [requestedPath, setRequestedPath] = useState(null);
  const layout = useMemo(() => fileSearchVirtualLayout(groups, collapsed, sizes.current), [groups, collapsed, revision]);
  const current = useRef(null);
  current.current = layout;

  const measure = useCallback(() => {
    let changed = false;
    for (const [key, element] of nodes.current) {
      const height = element.getBoundingClientRect().height;
      if (height > 0 && sizes.current.get(key) !== height) {
        sizes.current.set(key, height);
        changed = true;
      }
    }
    if (changed) {
      pendingAnchor.current ??= anchor.current;
      setRevision(value => value + 1);
    }
  }, []);

  const updateViewport = useCallback(() => {
    const scroller = scrollArea.current, list = resultsList.current;
    if (!scroller || !list) return;
    // Capture pending height changes before replacing the previous scroll anchor.
    measure();
    const top = scroller.getBoundingClientRect().top - list.getBoundingClientRect().top;
    const bounds = scroller.getBoundingClientRect();
    const toolbar = Number.parseFloat(scroller.style.getPropertyValue("--file-search-toolbar-height")) || 0;
    let first;
    for (const [key, element] of nodes.current) {
      if (!key.startsWith("row:")) continue;
      const row = element.getBoundingClientRect();
      if (row.bottom > bounds.top + toolbar + 48 && row.top < bounds.bottom && (!first || row.top < first.top)) first = { key, top: row.top, offset: row.top - bounds.top };
    }
    // Keep the original anchor through consecutive measurement batches.
    if (!pendingAnchor.current) anchor.current = first;
    setViewport(previous => previous.top === top && previous.bottom === top + scroller.clientHeight
      && previous.scrollTop === scroller.scrollTop ? previous : { top, bottom: top + scroller.clientHeight, scrollTop: scroller.scrollTop });
  }, [measure]);
  const scheduleViewport = useCallback(() => {
    if (frame.current != null) return;
    frame.current = requestAnimationFrame(() => { frame.current = null; updateViewport(); });
  }, [updateViewport]);
  const scrollTo = useCallback(top => {
    scrollArea.current.scrollTop = top;
    controlledScroll.current = scrollArea.current.scrollTop;
  }, []);


  useLayoutEffect(() => {
    const scroller = scrollArea.current, list = resultsList.current;
    if (!scroller || !list) return;
    let width = list.clientWidth;
    observer.current = new ResizeObserver(() => {
      if (list.clientWidth !== width) {
        width = list.clientWidth;
        pendingAnchor.current ??= anchor.current;
        sizes.current.clear();
        setRevision(value => value + 1);
      }
      measure();
      scheduleViewport();
    });
    observer.current.observe(scroller);
    observer.current.observe(list);
    for (const element of nodes.current.values()) observer.current.observe(element);
    const onScroll = () => {
      if (scroller.scrollTop !== controlledScroll.current && !pendingAnchor.current) anchor.current = null;
      controlledScroll.current = null;
      scheduleViewport();
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      observer.current.disconnect();
      observer.current = null;
      if (frame.current != null) cancelAnimationFrame(frame.current);
      frame.current = null;
    };
  }, [measure, scheduleViewport]);

  const previous = useRef(null);
  useLayoutEffect(() => {
    const before = previous.current;
    const savedAnchor = pendingAnchor.current;
    pendingAnchor.current = null;
    if (before && before.groups === groups && before.collapsed === collapsed && before.scope === scope && savedAnchor) {
      const element = nodes.current.get(savedAnchor.key), scroller = scrollArea.current;
      if (element && scroller) {
        scrollTo(scroller.scrollTop + element.getBoundingClientRect().top - scroller.getBoundingClientRect().top - savedAnchor.offset);
      }
    }
    previous.current = { groups, collapsed, scope };
    // Drop measurements and ref callbacks belonging to directories no longer displayed.
    for (const key of sizes.current.keys()) if (!layout.byKey.has(key)) sizes.current.delete(key);
    for (const key of callbacks.current.keys()) if (!layout.byKey.has(key)) callbacks.current.delete(key);
    measure();
    updateViewport();
  }, [layout, scope, measure, updateViewport]);

  const refForKey = useCallback(key => {
    if (!callbacks.current.has(key)) callbacks.current.set(key, element => {
      const previous = nodes.current.get(key);
      if (previous) observer.current?.unobserve(previous);
      if (element) {
        nodes.current.set(key, element);
        observer.current?.observe(element);
      } else nodes.current.delete(key);
    });
    return callbacks.current.get(key);
  }, []);

  const reveal = useCallback((path, focus = false, scroll = true) => {
    const layout = current.current;
    if (!layout.byKey.has(`row:${path}`)) return;
    if (scroll) { anchor.current = null; pendingAnchor.current = null; }
    pendingFocus.current = { path, focus, scroll };
    setRequestedPath(path);
    scheduleViewport();
  }, [scheduleViewport]);

  // Reveal twice if necessary: once with estimated offsets, then with the mounted
  // row's actual geometry. Focus only after the row is mounted and measured.
  useLayoutEffect(() => {
    const request = pendingFocus.current;
    if (!request) return;
    const scroller = scrollArea.current, list = resultsList.current;
    const index = layout.byKey.get(`row:${request.path}`);
    if (index == null || !scroller || !list) {
      pendingFocus.current = null;
      setRequestedPath(null);
      return;
    }
    const toolbar = Number.parseFloat(scroller.style.getPropertyValue("--file-search-toolbar-height")) || 0;
    const origin = list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const row = nodes.current.get(`row:${request.path}`);
    const bounds = row?.getBoundingClientRect();
    const top = bounds ? bounds.top - scroller.getBoundingClientRect().top + scroller.scrollTop : origin + layout.offsets[index];
    const bottom = bounds ? top + bounds.height : origin + layout.offsets[index + 1];
    if (request.scroll) {
      if (top < scroller.scrollTop + toolbar + 48) scrollTo(Math.max(0, top - toolbar - 48));
      else if (bottom > scroller.scrollTop + scroller.clientHeight) scrollTo(bottom - scroller.clientHeight);
    }
    if (row) {
      const editing = row.contains(document.activeElement) && document.activeElement.matches('input, textarea, [contenteditable="true"]');
      if (request.focus && !editing) row.focus({ preventScroll: true });
      pendingFocus.current = null;
      setRequestedPath(null);
    }
    updateViewport();
  });

  // A scroll can mount a new window without changing the height model. Capture
  // its anchor before paint, rather than waiting for ResizeObserver's delivery.
  useLayoutEffect(updateViewport);

  const segments = useMemo(() => fileSearchVirtualSegments(layout, viewport.top, viewport.bottom, [...pinned, requestedPath, pendingAnchor.current?.key.slice(4)]), [layout, viewport, pinned, requestedPath]);
  return { segments, layout, refForKey, reveal };
}
