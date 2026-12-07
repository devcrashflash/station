import test from "node:test";
import assert from "node:assert/strict";
import { readQuickLookShortcut, saveQuickLookShortcut, normalizeQuickLookShortcut, matchesQuickLookShortcut, quickLookShortcutFromEvent, quickLookShortcutBinding, isFileSearchRenameShortcut } from "./fileSearchShortcuts.js";

test("Quick Look defaults to Space and persists valid shortcuts", () => {
  let value;
  const storage = { getItem: () => value, setItem: (key, saved) => { value = saved; } };
  assert.equal(readQuickLookShortcut(storage), "Space");
  assert.equal(saveQuickLookShortcut("Super+Shift+KeyY", storage), "Shift+Super+KeyY");
  assert.equal(readQuickLookShortcut(storage), "Shift+Super+KeyY");
  value = "not-a-key";
  assert.equal(readQuickLookShortcut(storage), "Space");
  assert.equal(readQuickLookShortcut({ getItem() { throw Error("storage"); } }), "Space");
});

test("Quick Look recording accepts bare keys and combinations while reserving file actions", () => {
  assert.deepEqual(quickLookShortcutFromEvent({ key: " ", code: "Space" }), { status: "complete", shortcut: "Space" });
  assert.deepEqual(quickLookShortcutFromEvent({ key: "F3", code: "F3" }), { status: "complete", shortcut: "F3" });
  assert.deepEqual(quickLookShortcutFromEvent({ key: "y", code: "KeyY", metaKey: true }), { status: "complete", shortcut: "Super+KeyY" });
  assert.equal(quickLookShortcutFromEvent({ key: "Shift", code: "ShiftLeft", shiftKey: true }).status, "recording");
  assert.equal(quickLookShortcutFromEvent({ key: "Escape", code: "Escape" }).status, "cancel");
  for (const reserved of ["Enter", "F2", "Tab", "ArrowDown", "Super+KeyC", "Super+KeyO", "Super+KeyP"]) assert.throws(() => normalizeQuickLookShortcut(reserved), /reserved/);
});

test("Quick Look matches exact modifiers and ignores repeats, composition, and keyup", () => {
  const event = { type: "keydown", code: "KeyY", key: "y", metaKey: true };
  assert.equal(matchesQuickLookShortcut(event, "Super+KeyY"), true);
  assert.equal(matchesQuickLookShortcut({ ...event, shiftKey: true }, "Super+KeyY"), false);
  assert.equal(matchesQuickLookShortcut({ ...event, repeat: true }, "Super+KeyY"), false);
  assert.equal(matchesQuickLookShortcut({ ...event, isComposing: true }, "Super+KeyY"), false);
  assert.equal(matchesQuickLookShortcut({ ...event, type: "keyup" }, "Super+KeyY"), false);
  assert.equal(matchesQuickLookShortcut({ key: " " }, "Space"), true);
  assert.deepEqual(quickLookShortcutBinding("Shift+Super+KeyY"), { keyCode: 16, control: false, alt: false, shift: true, meta: true });
  assert.equal(quickLookShortcutBinding("F3").keyCode, 99);
});

test("Rename uses Enter on macOS and F2 on every platform without modifiers", () => {
  assert.equal(isFileSearchRenameShortcut({ key: "Enter" }, "MacIntel"), true);
  assert.equal(isFileSearchRenameShortcut({ key: "Enter" }, "Win32"), false);
  for (const platform of ["MacIntel", "Win32", "Linux"]) assert.equal(isFileSearchRenameShortcut({ key: "F2" }, platform), true);
  assert.equal(isFileSearchRenameShortcut({ key: "Enter", metaKey: true }, "MacIntel"), false);
  assert.equal(isFileSearchRenameShortcut({ key: "Enter", repeat: true }, "MacIntel"), false);
});
