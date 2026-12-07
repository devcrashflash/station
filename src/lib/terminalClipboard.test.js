import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import {
  MAX_OSC52_BYTES,
  createTerminalClipboardWriter,
  decodeOsc52Clipboard,
  registerTerminalClipboard,
  registerTerminalCopyHandler,
} from "./terminalClipboard.js";

const encode = (text) => Buffer.from(text).toString("base64");
const { Terminal } = createRequire(import.meta.url)("@xterm/xterm");
const sample = "• Highlight\n• Teaser für Events\n• WF-9924 → Sulu WF-9925\n\tGrüße 👋  \n"
  + "┌───┬────────────────────────┐\n│ 1 │ Publish without review │\n├───┼────────────────────────┤\n└───┴────────────────────────┘\n";

test("routes exact Unicode selections to native clipboard without using browser APIs", async () => {
  const writes = [];
  const write = createTerminalClipboardWriter({
    isNative: true,
    writeNative: async (text) => writes.push(text),
    clipboard: { writeText() { assert.fail("native copies must bypass the webview clipboard"); } },
    document: null,
  });
  await write(sample);
  // Text that happens to contain mojibake must not be rewritten either.
  await write("‚Ä¢ √º ‚Üí");
  assert.deepEqual(writes, [sample, "‚Ä¢ √º ‚Üí"]);
});

test("uses the browser Clipboard API outside Tauri", async () => {
  const writes = [];
  const write = createTerminalClipboardWriter({
    isNative: false,
    writeNative() { assert.fail("browser copies must not invoke native commands"); },
    clipboard: { async writeText(text) { writes.push(text); } },
    document: null,
  });
  await write(sample);
  assert.deepEqual(writes, [sample]);
});

function fallbackDocument(copySucceeds = true) {
  const calls = [];
  const textarea = {
    style: {},
    setAttribute() {},
    select() { calls.push("select"); },
    remove() { calls.push("remove"); },
  };
  const document = {
    activeElement: { isConnected: true, focus(options) { calls.push(options); } },
    createElement(tag) { assert.equal(tag, "textarea"); return textarea; },
    body: { appendChild(element) { assert.equal(element, textarea); calls.push("append"); } },
    execCommand(command) { assert.equal(command, "copy"); calls.push(textarea.value); return copySucceeds; },
  };
  return { document, calls };
}

test("browser fallback preserves text, removes its textarea, and restores focus", async () => {
  for (const clipboard of [undefined, { async writeText() { throw new Error("denied"); } }]) {
    const { document, calls } = fallbackDocument();
    const write = createTerminalClipboardWriter({ isNative: false, clipboard, document });
    await write(sample);
    assert.deepEqual(calls, ["append", "select", sample, "remove", { preventScroll: true }]);
  }
});

test("reports a failed fallback copy and still cleans up and restores focus", async () => {
  const { document, calls } = fallbackDocument(false);
  const errors = [];
  const write = createTerminalClipboardWriter({
    isNative: false, clipboard: null, document, onError: (error) => errors.push(error.message),
  });
  await write(sample);
  assert.deepEqual(errors, ["Could not copy terminal text."]);
  assert.deepEqual(calls.slice(-2), ["remove", { preventScroll: true }]);
});

test("explicit copy prevents xterm overwrite, preserves the selection and disposes its listener", () => {
  const element = new EventTarget();
  const writes = [];
  const terminal = { element, hasSelection: () => true, getSelection: () => sample };
  const registration = registerTerminalCopyHandler(terminal, (text) => writes.push(text));
  let defaultCopies = 0;
  element.addEventListener("copy", () => { defaultCopies += 1; });
  const event = new Event("copy", { cancelable: true });
  element.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  assert.equal(defaultCopies, 0);
  assert.deepEqual(writes, [sample]);
  registration.dispose();
  element.dispatchEvent(new Event("copy", { cancelable: true }));
  assert.equal(defaultCopies, 1);
  assert.deepEqual(writes, [sample]);
});

test("leaves copies with no terminal selection or an unrelated input alone", () => {
  for (const { selected, text, editable } of [
    { selected: false, text: "" },
    { selected: true, text: "" },
    { selected: true, text: sample, editable: true },
  ]) {
    const element = new EventTarget();
    if (editable) element.closest = () => element;
    const terminal = { element, hasSelection: () => selected, getSelection: () => text };
    const registration = registerTerminalCopyHandler(terminal, () => assert.fail("must keep default copy"));
    const event = new Event("copy", { cancelable: true });
    element.dispatchEvent(event);
    assert.equal(event.defaultPrevented, false);
    registration.dispose();
  }
});

test("handles copies targeted at xterm's own editable textarea", () => {
  const textarea = new EventTarget();
  textarea.closest = () => textarea;
  const terminal = {
    element: textarea, textarea, hasSelection: () => true, getSelection: () => sample,
  };
  const writes = [];
  const registration = registerTerminalCopyHandler(terminal, (text) => writes.push(text));
  const event = new Event("copy", { cancelable: true });
  textarea.dispatchEvent(event);
  assert.equal(event.defaultPrevented, true);
  assert.deepEqual(writes, [sample]);
  registration.dispose();
});

test("decodes UTF-8 clipboard text and supported targets without trimming content", () => {
  const text = `  server {\n\t# Grüße 👋\n}\n${sample}`;
  for (const target of ["", "c", "p", "s", "cp"]) {
    assert.equal(decodeOsc52Clipboard(`${target};${encode(text)}`), text);
  }
  assert.equal(decodeOsc52Clipboard("c;"), "");
  assert.equal(decodeOsc52Clipboard("c;aGk"), "hi");
  assert.equal(decodeOsc52Clipboard("c;aG\r\nk="), "hi");
});

test("ignores queries, unsupported targets, malformed base64 and invalid UTF-8", () => {
  for (const data of [null, "", "c", "c;?", ";?", "q;aGk=", "c;!!!!", "c;a", "c;a===", "c;====", "c;aGk=;extra", "c;/w=="]) {
    assert.equal(decodeOsc52Clipboard(data), null, String(data));
  }
});

test("bounds decoded clipboard writes", () => {
  assert.equal(decodeOsc52Clipboard(`c;${encode("x".repeat(MAX_OSC52_BYTES))}`).length, MAX_OSC52_BYTES);
  assert.equal(decodeOsc52Clipboard(`c;${encode("x".repeat(MAX_OSC52_BYTES + 1))}`), null);
});

test("xterm handles BEL, ST, and fragmented OSC 52 requests and disposes the handler", async () => {
  const terminal = new Terminal({ allowProposedApi: true });
  const writes = [];
  const registration = registerTerminalClipboard(terminal, async (text) => { writes.push(text); });
  const write = (data) => new Promise((resolve) => terminal.write(data, resolve));
  try {
    await write(`\x1b]52;c;${encode("first")}\x07`);
    await write(`\x1b]52;;${encode("Grüße 👋")}\x1b\\`);
    await write("\x1b]52;c;aG");
    await write("k=\x07");
    await write("\x1b]52;c;?\x07\x1b]52;c;invalid!\x07");
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(writes, ["first", "Grüße 👋", "hi"]);
    registration.dispose();
    await write(`\x1b]52;c;${encode("disposed")}\x07`);
    assert.equal(writes.length, 3);
  } finally {
    terminal.dispose();
  }
});

test("orders selection and OSC writes together and recovers after native clipboard failure", async () => {
  let handler;
  const terminal = { parser: { registerOscHandler(id, callback) { assert.equal(id, 52); handler = callback; } } };
  const calls = [];
  const errors = [];
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  const write = createTerminalClipboardWriter({
    isNative: true,
    clipboard: { writeText() { assert.fail("native failures must not retry through the webview"); } },
    async writeNative(text) {
      calls.push(text);
      if (text === "first") { await blocked; throw new Error("clipboard unavailable"); }
    },
    onError: (error) => errors.push(error.message),
  });
  registerTerminalClipboard(terminal, write);
  void write("first");
  assert.equal(handler(`c;${encode(sample)}`), true);
  void write("last selection");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["first"]);
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, ["first", sample, "last selection"]);
  assert.deepEqual(errors, ["clipboard unavailable"]);
});
