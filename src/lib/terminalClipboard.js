// Bound clipboard requests before decoding; xterm also bounds its OSC parser buffer.
export const MAX_OSC52_BYTES = 1024 * 1024;

async function writeBrowserClipboard(text, clipboard, document) {
  if (clipboard?.writeText) {
    try {
      await clipboard.writeText(text);
      return;
    } catch {
      // Some webviews expose the Clipboard API without granting access.
    }
  }

  const previouslyFocused = document.activeElement;
  const textarea = document.createElement("textarea");
  try {
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    Object.assign(textarea.style, { position: "fixed", opacity: "0", pointerEvents: "none" });
    document.body.appendChild(textarea);
    textarea.select();
    if (!document.execCommand("copy")) throw new Error("Could not copy terminal text.");
  } finally {
    textarea.remove();
    if (previouslyFocused?.isConnected) previouslyFocused.focus({ preventScroll: true });
  }
}

// Share one writer across a webview's panes and all copy sources. A separate
// OSC queue would allow an older OSC request to overtake a later selection.
export function createTerminalClipboardWriter({
  isNative,
  writeNative,
  clipboard = globalThis.navigator?.clipboard,
  document = globalThis.document,
  onError = console.error,
}) {
  let pending = Promise.resolve();
  return (text) => {
    pending = pending.then(() => (
      isNative ? writeNative(text) : writeBrowserClipboard(text, clipboard, document)
    )).catch(onError);
    return pending;
  };
}

export function registerTerminalCopyHandler(terminal, writeText) {
  const element = terminal.element;
  const onCopy = (event) => {
    // The listener belongs to xterm's element, so sibling search inputs retain
    // their own copy behavior. Also leave any other editable target alone.
    if (event.target !== terminal.textarea
      && event.target?.closest?.("input, textarea, [contenteditable]")) return;
    if (!terminal.hasSelection()) return;
    const text = terminal.getSelection();
    if (!text) return;
    event.preventDefault();
    // Run before xterm's bubbling copy listener so it cannot overwrite the
    // native clipboard with a webview-generated representation.
    event.stopImmediatePropagation();
    void writeText(text);
  };
  element.addEventListener("copy", onCopy, { capture: true });
  return { dispose: () => element.removeEventListener("copy", onCopy, { capture: true }) };
}

export function decodeOsc52Clipboard(data) {
  if (typeof data !== "string" || data.length > Math.ceil(MAX_OSC52_BYTES / 3) * 4 + 32) return null;
  const separator = data.indexOf(";");
  if (separator < 0) return null;
  const targets = data.slice(0, separator);
  // Station exposes one system clipboard; common selection targets alias it.
  if (!/^[cps]*$/.test(targets)) return null;
  const encoded = data.slice(separator + 1).replace(/[\r\n]/g, "");
  // Queries deliberately receive no response. Invalid input must not clear the clipboard.
  if (encoded === "?" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==?|[A-Za-z0-9+/]{3}=?)?$/.test(encoded)) return null;
  try {
    const binary = atob(encoded);
    if (binary.length > MAX_OSC52_BYTES) return null;
    return new TextDecoder("utf-8", { fatal: true }).decode(
      Uint8Array.from(binary, (character) => character.charCodeAt(0)),
    );
  } catch {
    return null;
  }
}

export function registerTerminalClipboard(terminal, writeText, onError = console.error) {
  return terminal.parser.registerOscHandler(52, (data) => {
    const text = decodeOsc52Clipboard(data);
    if (text !== null) {
      try {
        // Enqueue immediately with selections in the shared writer.
        Promise.resolve(writeText(text)).catch(onError);
      } catch (error) {
        onError(error);
      }
    }
    return true;
  });
}
