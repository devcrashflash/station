import { shortcutPreviewFromKeyboardEvent } from "./keyboardShortcut.js";

export const DEFAULT_QUICK_LOOK_SHORTCUT = "Space";
export const QUICK_LOOK_SHORTCUT_KEY = "dcf-file-search-quick-look-shortcut-v1";
export const QUICK_LOOK_SHORTCUT_CHANGED_EVENT = "file-search-quick-look-shortcut-changed";

// Physical KeyboardEvent.code -> HIToolbox Events.h virtual key code. Using
// physical keys keeps the webview and native Quick Look panel in agreement.
const MAC_KEY_CODES = {
  "KeyA": 0,
  "KeyS": 1,
  "KeyD": 2,
  "KeyF": 3,
  "KeyH": 4,
  "KeyG": 5,
  "KeyZ": 6,
  "KeyX": 7,
  "KeyC": 8,
  "KeyV": 9,
  "KeyB": 11,
  "KeyQ": 12,
  "KeyW": 13,
  "KeyE": 14,
  "KeyR": 15,
  "KeyY": 16,
  "KeyT": 17,
  "Digit1": 18,
  "Digit2": 19,
  "Digit3": 20,
  "Digit4": 21,
  "Digit6": 22,
  "Digit5": 23,
  "Equal": 24,
  "Digit9": 25,
  "Digit7": 26,
  "Minus": 27,
  "Digit8": 28,
  "Digit0": 29,
  "BracketRight": 30,
  "KeyO": 31,
  "KeyU": 32,
  "BracketLeft": 33,
  "KeyI": 34,
  "KeyP": 35,
  "KeyL": 37,
  "KeyJ": 38,
  "Quote": 39,
  "KeyK": 40,
  "Semicolon": 41,
  "Backslash": 42,
  "Comma": 43,
  "Slash": 44,
  "KeyN": 45,
  "KeyM": 46,
  "Period": 47,
  "Backquote": 50,
  "Enter": 36,
  "Tab": 48,
  "Space": 49,
  "Backspace": 51,
  "Escape": 53,
  "F17": 64,
  "F18": 79,
  "F19": 80,
  "F20": 90,
  "F5": 96,
  "F6": 97,
  "F7": 98,
  "F3": 99,
  "F8": 100,
  "F9": 101,
  "F11": 103,
  "F13": 105,
  "F16": 106,
  "F14": 107,
  "F10": 109,
  "F12": 111,
  "F15": 113,
  "Home": 115,
  "PageUp": 116,
  "Delete": 117,
  "F4": 118,
  "End": 119,
  "F2": 120,
  "PageDown": 121,
  "F1": 122,
  "ArrowLeft": 123,
  "ArrowRight": 124,
  "ArrowDown": 125,
  "ArrowUp": 126
};
const MODIFIERS = ["Control", "Alt", "Shift", "Super"];
const NAVIGATION_KEYS = new Set(["Enter", "F2", "Backspace", "Delete", "Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"]);
const WORKSPACE_KEYS = new Set(["KeyA", "KeyC", "KeyO", "KeyI", "KeyB", "KeyP", "KeyT", "KeyW", "KeyQ", "KeyH", "KeyM", "Comma", ...Array.from({ length: 10 }, (_, i) => `Digit${i}`)]);

export function normalizeQuickLookShortcut(value) {
  const tokens = String(value || "").split("+");
  const code = tokens.at(-1);
  const modifiers = tokens.slice(0, -1);
  if (!Object.hasOwn(MAC_KEY_CODES, code) || modifiers.some(token => !MODIFIERS.includes(token)) || new Set(modifiers).size !== modifiers.length) {
    throw new Error("Choose a letter, number, function key, Space, or a modified key combination.");
  }
  if (["Escape", "Tab"].includes(code) || (!modifiers.length && NAVIGATION_KEYS.has(code))
    || (!modifiers.includes("Alt") && !modifiers.includes("Shift") && (modifiers.includes("Super") || modifiers.includes("Control")) && WORKSPACE_KEYS.has(code))) {
    throw new Error("That shortcut is reserved for navigation, Rename, or another file or app action.");
  }
  return [...MODIFIERS.filter(token => modifiers.includes(token)), code].join("+");
}

export function readQuickLookShortcut(storage = globalThis.localStorage) {
  try { return normalizeQuickLookShortcut(storage?.getItem(QUICK_LOOK_SHORTCUT_KEY) || DEFAULT_QUICK_LOOK_SHORTCUT); }
  catch { return DEFAULT_QUICK_LOOK_SHORTCUT; }
}

export function saveQuickLookShortcut(value, storage = globalThis.localStorage) {
  const shortcut = normalizeQuickLookShortcut(value);
  storage.setItem(QUICK_LOOK_SHORTCUT_KEY, shortcut);
  return shortcut;
}

export function quickLookShortcutFromEvent(event) {
  if (event.key === "Escape") return { status: "cancel" };
  if (/^(?:Shift|Control|Alt|Meta)(?:Left|Right)$/.test(event.code || "")) return { status: "recording" };
  try { return { status: "complete", shortcut: normalizeQuickLookShortcut(shortcutPreviewFromKeyboardEvent(event)) }; }
  catch (error) { return { status: "error", error: error.message }; }
}

export function quickLookShortcutBinding(shortcut) {
  const tokens = normalizeQuickLookShortcut(shortcut).split("+");
  return { keyCode: MAC_KEY_CODES[tokens.at(-1)], control: tokens.includes("Control"), alt: tokens.includes("Alt"), shift: tokens.includes("Shift"), meta: tokens.includes("Super") };
}

export function matchesQuickLookShortcut(event, shortcut) {
  if (event.isComposing || event.repeat || (event.type && event.type !== "keydown")) return false;
  const tokens = normalizeQuickLookShortcut(shortcut).split("+");
  const code = event.code || (event.key === " " ? "Space" : "");
  return code === tokens.at(-1) && Boolean(event.ctrlKey) === tokens.includes("Control")
    && Boolean(event.altKey) === tokens.includes("Alt") && Boolean(event.shiftKey) === tokens.includes("Shift") && Boolean(event.metaKey) === tokens.includes("Super");
}

export function isFileSearchRenameShortcut(event, platform = globalThis.navigator?.platform || "") {
  return !event.repeat && !event.isComposing && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey
    && (event.key === "F2" || (/mac/i.test(platform) && event.key === "Enter"));
}
