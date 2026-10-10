import { readClipboard, writeClipboard } from "./clipboard";
import {
  resolveTextShortcut,
  type FieldState,
  type TextShortcut,
} from "./textFieldKeys";

/**
 * 给输入框接上系统剪贴板和文本导航快捷键，并把页面上的普通选区写入剪贴板。
 * WKWebView 会把 ⌘A 做成整页全选、把 ⌘←/⌘→ 当成历史返回/前进，这里自行落地。
 * CodeMirror 正文由编辑器自己处理。
 */
export function installEditableClipboard(): void {
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("copy", (e) => onClipboard(e, "copy"), true);
  document.addEventListener("cut", (e) => onClipboard(e, "cut"), true);
  document.addEventListener("paste", (e) => onClipboard(e, "paste"), true);
  document.addEventListener("focusin", onFocusIn, true);
  void listenMenuCopy();
  void listenMenuSelectAll();
}

const SKIP_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

let lastPasteAt = 0;
let lastCutAt = 0;
let lastEditable: HTMLElement | null = null;

function isTextField(
  el: EventTarget | null,
): el is HTMLInputElement | HTMLTextAreaElement {
  if (el instanceof HTMLTextAreaElement) return true;
  if (!(el instanceof HTMLInputElement)) return false;
  return !SKIP_INPUT_TYPES.has((el.type || "text").toLowerCase());
}

function asTextField(
  el: EventTarget | null,
): HTMLInputElement | HTMLTextAreaElement | null {
  if (!(el instanceof HTMLElement) || el.closest(".cm-content")) return null;
  const field = isTextField(el) ? el : el.closest("input, textarea");
  if (!isTextField(field) || field.disabled || field.closest(".cm-content")) {
    return null;
  }
  return field;
}

function inCodeMirror(el: EventTarget | null): boolean {
  return el instanceof HTMLElement && !!el.closest(".cm-content");
}

function resolveField(
  from: EventTarget | null,
): HTMLInputElement | HTMLTextAreaElement | null {
  return asTextField(from) ?? asTextField(document.activeElement);
}

function fieldState(el: HTMLInputElement | HTMLTextAreaElement): FieldState {
  return {
    value: el.value,
    selectionStart: el.selectionStart ?? 0,
    selectionEnd: el.selectionEnd ?? el.value.length,
    selectionDirection: el.selectionDirection ?? "none",
    isTextarea: el instanceof HTMLTextAreaElement,
  };
}

function onFocusIn(e: FocusEvent): void {
  const field = asTextField(e.target);
  if (field) {
    lastEditable = field;
    return;
  }
  if (e.target instanceof HTMLElement && e.target.closest(".cm-content")) {
    lastEditable = e.target.closest(".cm-content") as HTMLElement;
  }
}

function selectedText(el: HTMLInputElement | HTMLTextAreaElement): string {
  const start = el.selectionStart;
  const end = el.selectionEnd;
  if (start == null || end == null) return el.value;
  return el.value.slice(start, end);
}

function replaceSelection(
  el: HTMLInputElement | HTMLTextAreaElement,
  text: string,
): void {
  if (el.readOnly) return;
  const start = el.selectionStart;
  const end = el.selectionEnd;
  if (start == null || end == null) {
    el.value = text;
  } else {
    el.setRangeText(text, start, end, "end");
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function applyCaret(
  el: HTMLInputElement | HTMLTextAreaElement,
  shortcut: Extract<TextShortcut, { action: "caret" }>,
): void {
  try {
    el.setSelectionRange(shortcut.start, shortcut.end, shortcut.direction);
  } catch {
    /* type=number 等不支持 setSelectionRange */
  }
}

export function selectAllFocused(): void {
  const active = document.activeElement;
  const field =
    asTextField(active) ??
    (lastEditable?.isConnected ? asTextField(lastEditable) : null);
  if (field) {
    field.focus();
    field.select();
    return;
  }
  const cm =
    (active instanceof HTMLElement && active.closest(".cm-content")) ||
    (lastEditable?.isConnected && lastEditable.closest(".cm-content")
      ? lastEditable
      : null);
  if (cm instanceof HTMLElement) {
    cm.focus();
    document.execCommand("selectAll");
  }
}

/** 把当前输入框选区，或页面上选中的文字，写入系统剪贴板。 */
function copyFocusedSelection(): void {
  const active = document.activeElement;
  if (active instanceof HTMLElement) {
    const cm = active.closest(".cm-content");
    if (cm instanceof HTMLElement) {
      cm.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "c",
          code: "KeyC",
          bubbles: true,
          cancelable: true,
          metaKey: IS_MAC,
          ctrlKey: !IS_MAC,
        }),
      );
      return;
    }
  }
  const field = resolveField(active);
  const fieldText = field ? selectedText(field) : "";
  if (fieldText) {
    void writeClipboard(fieldText);
    return;
  }
  const text = window.getSelection()?.toString() ?? "";
  if (text) void writeClipboard(text);
}

async function listenMenuCopy(): Promise<void> {
  try {
    const { listen } = await import("@tauri-apps/api/event");
    await listen("menu-edit-copy", () => copyFocusedSelection());
  } catch {
    /* 浏览器预览没有 Tauri */
  }
}

async function listenMenuSelectAll(): Promise<void> {
  try {
    const { listen } = await import("@tauri-apps/api/event");
    await listen("menu-edit-select-all", () => selectAllFocused());
  } catch {
    /* 浏览器预览没有 Tauri */
  }
}

function onKey(e: KeyboardEvent): void {
  const field = resolveField(e.target);
  const shortcut = resolveTextShortcut(e, {
    platformMac: IS_MAC,
    inTextField: !!field,
    inCodeMirror: !field && (inCodeMirror(e.target) || inCodeMirror(document.activeElement)),
    field: field ? fieldState(field) : undefined,
  });
  if (!shortcut) return;

  if (shortcut.action === "preventBrowserDefault") {
    e.preventDefault();
    return;
  }

  if (!field) {
    if (shortcut.action === "selectAll") {
      e.preventDefault();
      selectAllFocused();
    } else if (shortcut.action === "clipboard" && shortcut.kind === "copy") {
      const text = window.getSelection()?.toString() ?? "";
      if (text) {
        e.preventDefault();
        void writeClipboard(text);
      }
    }
    return;
  }

  e.preventDefault();
  if (shortcut.action === "selectAll") {
    field.select();
    return;
  }
  if (shortcut.action === "caret") {
    applyCaret(field, shortcut);
    return;
  }
  runAction(field, shortcut.kind, null);
}

function onClipboard(e: Event, kind: "copy" | "cut" | "paste"): void {
  const field = resolveField(e.target);
  if (!field) return;
  const ev = e as ClipboardEvent;
  if (kind === "paste" && Date.now() - lastPasteAt < 80) {
    ev.preventDefault();
    return;
  }
  if (kind === "cut" && Date.now() - lastCutAt < 80) {
    ev.preventDefault();
    return;
  }
  ev.preventDefault();
  if (kind === "paste") {
    const sync = ev.clipboardData?.getData("text/plain") ?? "";
    runAction(field, "paste", sync || null);
    return;
  }
  const text = selectedText(field);
  if (!text) return;
  try {
    ev.clipboardData?.setData("text/plain", text);
  } catch {
    /* WKWebView 可能禁止 setData */
  }
  runAction(field, kind, null);
}

function runAction(
  field: HTMLInputElement | HTMLTextAreaElement,
  kind: "copy" | "cut" | "paste",
  pasteText: string | null,
): void {
  if (kind === "paste") {
    lastPasteAt = Date.now();
    if (pasteText) {
      replaceSelection(field, pasteText);
      return;
    }
    void readClipboard().then((text) => {
      if (text) replaceSelection(field, text);
    });
    return;
  }
  const text = selectedText(field);
  if (!text) return;
  void writeClipboard(text);
  if (kind === "cut") {
    lastCutAt = Date.now();
    replaceSelection(field, "");
  }
}
