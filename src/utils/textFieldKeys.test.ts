import { describe, expect, it } from "vitest";
import { lineBounds, resolveTextShortcut, type FieldState } from "./textFieldKeys";

function key(
  partial: Partial<Parameters<typeof resolveTextShortcut>[0]> & { key: string },
): Parameters<typeof resolveTextShortcut>[0] {
  return {
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...partial,
  };
}

function field(partial: Partial<FieldState> & { value: string }): FieldState {
  const pos = partial.selectionStart ?? 0;
  return {
    selectionStart: pos,
    selectionEnd: partial.selectionEnd ?? pos,
    selectionDirection: "none",
    isTextarea: false,
    ...partial,
  };
}

describe("lineBounds", () => {
  it("treats a single-line input as the whole value", () => {
    expect(lineBounds("hello", 3, false)).toEqual({ start: 0, end: 5 });
  });

  it("finds the current line in a textarea", () => {
    const v = "abc\ndef\nghi";
    expect(lineBounds(v, 0, true)).toEqual({ start: 0, end: 3 });
    expect(lineBounds(v, 5, true)).toEqual({ start: 4, end: 7 });
    expect(lineBounds(v, 10, true)).toEqual({ start: 8, end: 11 });
  });

  it("keeps caret 0 on a leading newline", () => {
    expect(lineBounds("\nabc", 0, true)).toEqual({ start: 0, end: 0 });
    expect(lineBounds("\nabc", 1, true)).toEqual({ start: 1, end: 4 });
  });
});

describe("resolveTextShortcut macOS", () => {
  const macField = {
    platformMac: true,
    inTextField: true,
    inCodeMirror: false,
    field: field({ value: "hello world", selectionStart: 5 }),
  };

  it("⌘A selects all", () => {
    expect(
      resolveTextShortcut(key({ key: "a", metaKey: true }), macField),
    ).toEqual({ action: "selectAll" });
  });

  it("Ctrl+A jumps to line start (emacs)", () => {
    expect(
      resolveTextShortcut(key({ key: "a", ctrlKey: true }), macField),
    ).toEqual({ action: "caret", start: 0, end: 0, direction: "none" });
  });

  it("Ctrl+E jumps to line end", () => {
    expect(
      resolveTextShortcut(key({ key: "e", ctrlKey: true }), macField),
    ).toEqual({ action: "caret", start: 11, end: 11, direction: "none" });
  });

  it("⌘← / ⌘→ jump to line start and end", () => {
    expect(
      resolveTextShortcut(key({ key: "ArrowLeft", metaKey: true }), macField),
    ).toEqual({ action: "caret", start: 0, end: 0, direction: "none" });
    expect(
      resolveTextShortcut(key({ key: "ArrowRight", metaKey: true }), macField),
    ).toEqual({ action: "caret", start: 11, end: 11, direction: "none" });
  });

  it("⌘⇧← extends to line start", () => {
    expect(
      resolveTextShortcut(
        key({ key: "ArrowLeft", metaKey: true, shiftKey: true }),
        macField,
      ),
    ).toEqual({
      action: "caret",
      start: 0,
      end: 5,
      direction: "backward",
    });
  });

  it("⌘↑ / ⌘↓ jump to document start and end in a textarea", () => {
    const ctx = {
      ...macField,
      field: field({
        value: "ab\ncd",
        selectionStart: 4,
        isTextarea: true,
      }),
    };
    expect(
      resolveTextShortcut(key({ key: "ArrowUp", metaKey: true }), ctx),
    ).toEqual({ action: "caret", start: 0, end: 0, direction: "none" });
    expect(
      resolveTextShortcut(key({ key: "ArrowDown", metaKey: true }), ctx),
    ).toEqual({ action: "caret", start: 5, end: 5, direction: "none" });
  });

  it("⌘← in a textarea jumps to the current line, not the document", () => {
    const ctx = {
      ...macField,
      field: field({
        value: "abc\ndef",
        selectionStart: 5,
        isTextarea: true,
      }),
    };
    expect(
      resolveTextShortcut(key({ key: "ArrowLeft", metaKey: true }), ctx),
    ).toEqual({ action: "caret", start: 4, end: 4, direction: "none" });
    expect(
      resolveTextShortcut(key({ key: "ArrowRight", metaKey: true }), ctx),
    ).toEqual({ action: "caret", start: 7, end: 7, direction: "none" });
  });

  it("⌘C / ⌘V map to clipboard actions", () => {
    expect(
      resolveTextShortcut(key({ key: "c", metaKey: true }), macField),
    ).toEqual({ action: "clipboard", kind: "copy" });
    expect(
      resolveTextShortcut(key({ key: "v", metaKey: true }), macField),
    ).toEqual({ action: "clipboard", kind: "paste" });
  });

  it("ignores composing IME input", () => {
    expect(
      resolveTextShortcut(
        key({ key: "a", metaKey: true, isComposing: true }),
        macField,
      ),
    ).toBeNull();
  });
});

describe("resolveTextShortcut Windows", () => {
  const win = {
    platformMac: false,
    inTextField: true,
    inCodeMirror: false,
    field: field({ value: "hello", selectionStart: 2 }),
  };

  it("Ctrl+A selects all", () => {
    expect(
      resolveTextShortcut(key({ key: "a", ctrlKey: true }), win),
    ).toEqual({ action: "selectAll" });
  });

  it("Home / End jump to line bounds", () => {
    expect(resolveTextShortcut(key({ key: "Home" }), win)).toEqual({
      action: "caret",
      start: 0,
      end: 0,
      direction: "none",
    });
    expect(resolveTextShortcut(key({ key: "End" }), win)).toEqual({
      action: "caret",
      start: 5,
      end: 5,
      direction: "none",
    });
  });

  it("does not steal Ctrl+Arrow (word jump)", () => {
    expect(
      resolveTextShortcut(key({ key: "ArrowLeft", ctrlKey: true }), win),
    ).toBeNull();
  });
});

describe("resolveTextShortcut outside text fields", () => {
  it("blocks WKWebView history keys in CodeMirror", () => {
    expect(
      resolveTextShortcut(key({ key: "ArrowLeft", metaKey: true }), {
        platformMac: true,
        inTextField: false,
        inCodeMirror: true,
      }),
    ).toEqual({ action: "preventBrowserDefault" });
  });

  it("lets CodeMirror handle ⌘A after preventing page-wide select", () => {
    expect(
      resolveTextShortcut(key({ key: "a", metaKey: true }), {
        platformMac: true,
        inTextField: false,
        inCodeMirror: true,
      }),
    ).toEqual({ action: "preventBrowserDefault" });
  });

  it("⌘C copies a plain page selection", () => {
    const page = { platformMac: true, inTextField: false, inCodeMirror: false };
    expect(resolveTextShortcut(key({ key: "c", metaKey: true }), page)).toEqual({
      action: "clipboard",
      kind: "copy",
    });
    expect(resolveTextShortcut(key({ key: "v", metaKey: true }), page)).toBeNull();
    expect(resolveTextShortcut(key({ key: "x", metaKey: true }), page)).toBeNull();
  });

  it("leaves ⌘C to CodeMirror", () => {
    expect(
      resolveTextShortcut(key({ key: "c", metaKey: true }), {
        platformMac: true,
        inTextField: false,
        inCodeMirror: true,
      }),
    ).toBeNull();
  });

  it("Ctrl+C copies a plain page selection on Windows", () => {
    expect(
      resolveTextShortcut(key({ key: "c", ctrlKey: true }), {
        platformMac: false,
        inTextField: false,
        inCodeMirror: false,
      }),
    ).toEqual({ action: "clipboard", kind: "copy" });
  });
});
