/** 文本框快捷键判定（纯函数，便于测试）。WKWebView 会抢走 ⌘A / ⌘← / ⌘→，需自行落地。 */

export type KeyLike = {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
};

export type FieldState = {
  value: string;
  selectionStart: number;
  selectionEnd: number;
  selectionDirection?: "forward" | "backward" | "none";
  isTextarea: boolean;
};

export type ShortcutCtx = {
  platformMac: boolean;
  inTextField: boolean;
  inCodeMirror: boolean;
  field?: FieldState;
};

export type TextShortcut =
  | { action: "selectAll" }
  | {
      action: "caret";
      start: number;
      end: number;
      direction?: "forward" | "backward" | "none";
    }
  | { action: "clipboard"; kind: "copy" | "cut" | "paste" }
  | { action: "preventBrowserDefault" };

export function lineBounds(
  value: string,
  pos: number,
  isTextarea: boolean,
): { start: number; end: number } {
  const n = value.length;
  const p = Math.max(0, Math.min(pos, n));
  if (!isTextarea) return { start: 0, end: n };
  const start = p <= 0 ? 0 : value.lastIndexOf("\n", p - 1) + 1;
  const nl = value.indexOf("\n", p);
  return { start, end: nl < 0 ? n : nl };
}

function caretOf(field: FieldState): number {
  return field.selectionDirection === "backward"
    ? field.selectionStart
    : field.selectionEnd;
}

function extendCaret(pos: number, extend: boolean, field: FieldState): TextShortcut {
  if (!extend) return { action: "caret", start: pos, end: pos, direction: "none" };
  const { selectionStart: s, selectionEnd: e, selectionDirection: dir } = field;
  const anchor = s === e ? s : dir === "backward" ? e : s;
  return {
    action: "caret",
    start: Math.min(anchor, pos),
    end: Math.max(anchor, pos),
    direction: pos < anchor ? "backward" : "forward",
  };
}

function isLetter(e: KeyLike, letter: string): boolean {
  return e.key.toLowerCase() === letter || e.code === `Key${letter.toUpperCase()}`;
}

function clipboardKind(e: KeyLike): "copy" | "cut" | "paste" | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return null;
  if (isLetter(e, "c")) return "copy";
  if (isLetter(e, "x")) return "cut";
  if (isLetter(e, "v")) return "paste";
  return null;
}

export function resolveTextShortcut(e: KeyLike, ctx: ShortcutCtx): TextShortcut | null {
  if (e.isComposing) return null;

  const mac = ctx.platformMac;
  const mod = mac ? e.metaKey : e.ctrlKey;
  const ctrlOnly = e.ctrlKey && !e.metaKey && !e.altKey;

  if (ctx.inTextField) {
    const clip = clipboardKind(e);
    if (clip) return { action: "clipboard", kind: clip };
  } else if (!ctx.inCodeMirror && clipboardKind(e) === "copy") {
    // 页面上的普通选区（仓库路径、邮箱等）用 ⌘C 复制。
    return { action: "clipboard", kind: "copy" };
  }

  // ⌘A / Ctrl+A：全选。macOS 上 Ctrl+A 是行首（emacs），不算全选。
  if (mod && !e.altKey && !e.shiftKey && isLetter(e, "a")) {
    if (ctx.inTextField) return { action: "selectAll" };
    if (ctx.inCodeMirror) return { action: "preventBrowserDefault" };
  }

  if (!ctx.inTextField || !ctx.field) {
    // WKWebView 把 ⌘←/⌘→ 当成历史返回/前进；CodeMirror 自己会处理光标。
    if (mac && e.metaKey && !e.ctrlKey && !e.altKey) {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        return { action: "preventBrowserDefault" };
      }
    }
    return null;
  }

  const field = ctx.field;
  const caret = caretOf(field);
  const { start: lineStart, end: lineEnd } = lineBounds(
    field.value,
    caret,
    field.isTextarea,
  );
  const docStart = 0;
  const docEnd = field.value.length;
  const extend = e.shiftKey;

  if (mac && ctrlOnly && isLetter(e, "a")) return extendCaret(lineStart, extend, field);
  if (mac && ctrlOnly && isLetter(e, "e")) return extendCaret(lineEnd, extend, field);

  if (e.key === "Home" && !e.altKey) {
    const target = !mac && e.ctrlKey ? docStart : lineStart;
    return extendCaret(target, extend, field);
  }
  if (e.key === "End" && !e.altKey) {
    const target = !mac && e.ctrlKey ? docEnd : lineEnd;
    return extendCaret(target, extend, field);
  }

  if (mac && e.metaKey && !e.ctrlKey && !e.altKey) {
    if (e.key === "ArrowLeft") return extendCaret(lineStart, extend, field);
    if (e.key === "ArrowRight") return extendCaret(lineEnd, extend, field);
    if (e.key === "ArrowUp") return extendCaret(docStart, extend, field);
    if (e.key === "ArrowDown") return extendCaret(docEnd, extend, field);
  }

  return null;
}
