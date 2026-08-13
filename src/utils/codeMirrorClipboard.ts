import { Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import { readClipboard, writeClipboard } from "./clipboard";

/** 用编辑器选区处理复制/剪切/粘贴，不依赖 webview 的 DOM 选区。 */
export function handleClipboardEvent(
  view: EditorView,
  event: ClipboardEvent,
  kind: "copy" | "cut" | "paste",
): boolean {
  if (kind === "paste") return handlePaste(event, view);
  return handleCopy(event, view, kind === "cut");
}

export function worktreeClipboard(): Extension {
  return [
    Prec.highest(
      EditorView.domEventHandlers({
        copy(event, view) {
          return handleCopy(event, view, false);
        },
        cut(event, view) {
          return handleCopy(event, view, true);
        },
        paste(event, view) {
          return handlePaste(event, view);
        },
      }),
    ),
    Prec.highest(
      keymap.of([
        { key: "Mod-c", run: (v) => copySelection(v, false), preventDefault: true },
        { key: "Mod-x", run: (v) => copySelection(v, true), preventDefault: true },
        { key: "Mod-v", run: keymapPaste, preventDefault: true },
      ]),
    ),
  ];
}

function selectedOrLineText(view: EditorView): string {
  const ranges = view.state.selection.ranges.filter((r) => !r.empty);
  if (ranges.length) {
    return ranges.map((r) => view.state.sliceDoc(r.from, r.to)).join("\n");
  }
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  return view.state.sliceDoc(line.from, line.to);
}

function insertText(view: EditorView, text: string) {
  view.dispatch(view.state.replaceSelection(text));
  view.focus();
}

function deleteCopied(view: EditorView) {
  const { from, to } = view.state.selection.main;
  if (from !== to) {
    view.dispatch(view.state.replaceSelection(""));
    return;
  }
  const line = view.state.doc.lineAt(from);
  const end = line.number < view.state.doc.lines ? line.to + 1 : line.to;
  view.dispatch({ changes: { from: line.from, to: end } });
}

function writeEventClipboard(event: ClipboardEvent, text: string) {
  try {
    event.clipboardData?.setData("text/plain", text);
  } catch {
    /* WKWebView 可能禁止 setData */
  }
  void writeClipboard(text);
}

function handleCopy(event: ClipboardEvent, view: EditorView, cut: boolean): boolean {
  const text = selectedOrLineText(view);
  event.preventDefault();
  writeEventClipboard(event, text);
  if (cut && !view.state.readOnly) deleteCopied(view);
  return true;
}

function handlePaste(event: ClipboardEvent, view: EditorView): boolean {
  if (view.state.readOnly) return false;
  event.preventDefault();
  markPaste();
  const sync = event.clipboardData?.getData("text/plain") ?? "";
  if (sync) {
    insertText(view, sync);
    return true;
  }
  void readClipboard().then((text) => {
    if (text) insertText(view, text);
  });
  return true;
}

export function handleClipboardKey(view: EditorView, key: "c" | "x" | "v"): boolean {
  if (key === "v") return keymapPaste(view);
  return copySelection(view, key === "x");
}

function copySelection(view: EditorView, cut: boolean): boolean {
  const text = selectedOrLineText(view);
  void writeClipboard(text);
  if (cut && !view.state.readOnly) deleteCopied(view);
  return true;
}

function keymapPaste(view: EditorView): boolean {
  if (view.state.readOnly) return false;
  if (Date.now() - lastPasteAt < 80) return true;
  const started = Date.now();
  void readClipboard().then((text) => {
    if (!text) return;
    if (lastPasteAt >= started) return;
    insertText(view, text);
  });
  return true;
}

let lastPasteAt = 0;

function markPaste() {
  lastPasteAt = Date.now();
}
