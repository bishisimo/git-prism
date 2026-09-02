import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import type { Extension } from "@codemirror/state";

const prismHighlightStyle = HighlightStyle.define([
  { tag: t.comment, color: "var(--text-faint)", fontStyle: "italic" },
  { tag: t.lineComment, color: "var(--text-faint)", fontStyle: "italic" },
  { tag: t.blockComment, color: "var(--text-faint)", fontStyle: "italic" },
  { tag: t.keyword, color: "var(--accent-deep)" },
  { tag: t.controlKeyword, color: "var(--accent-deep)" },
  { tag: t.definitionKeyword, color: "var(--accent-deep)" },
  { tag: t.moduleKeyword, color: "var(--accent-deep)" },
  { tag: t.operatorKeyword, color: "var(--accent-deep)" },
  { tag: t.number, color: "var(--warn)" },
  { tag: t.bool, color: "var(--warn)" },
  { tag: t.null, color: "var(--warn)" },
  { tag: t.atom, color: "var(--warn)" },
  { tag: t.string, color: "var(--ok)" },
  { tag: t.special(t.string), color: "var(--ok)" },
  { tag: t.character, color: "var(--ok)" },
  { tag: t.regexp, color: "var(--accent)" },
  { tag: t.typeName, color: "var(--info)" },
  { tag: t.className, color: "var(--info)" },
  { tag: t.namespace, color: "var(--info)" },
  { tag: t.macroName, color: "var(--info)" },
  { tag: t.function(t.variableName), color: "var(--info)" },
  { tag: t.function(t.propertyName), color: "var(--info)" },
  { tag: t.definition(t.variableName), color: "var(--text)" },
  { tag: t.variableName, color: "var(--text)" },
  { tag: t.propertyName, color: "var(--text)" },
  { tag: t.attributeName, color: "var(--ok)" },
  { tag: t.tagName, color: "var(--info)" },
  { tag: t.angleBracket, color: "var(--text-dim)" },
  { tag: t.meta, color: "var(--accent)" },
  { tag: t.heading, color: "var(--ok)", fontWeight: "600" },
  { tag: t.link, color: "var(--warn)" },
  { tag: t.url, color: "var(--warn)" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strong, fontWeight: "600" },
  { tag: t.invalid, color: "var(--danger)" },
]);

/** 用应用 CSS 变量着色，浅/深色随 data-theme 切换。 */
export function prismEditorTheme(dark: boolean): Extension {
  return [
    EditorView.theme(
      {
        "&": {
          height: "100%",
          fontSize: "12.5px",
          backgroundColor: "var(--bg-editor)",
          color: "var(--text)",
        },
        ".cm-scroller": {
          fontFamily: "var(--mono)",
          lineHeight: "1.55",
          overflow: "auto",
        },
        ".cm-content": {
          caretColor: "var(--text)",
          padding: "8px 0",
        },
        ".cm-line": {
          padding: "0 14px 0 8px",
        },
        ".cm-gutters": {
          backgroundColor: "var(--bg-editor)",
          color: "var(--text-faint)",
          border: "none",
          borderRight: "1px solid var(--border-subtle)",
        },
        ".cm-lineNumbers .cm-gutterElement": {
          minWidth: "44px",
          padding: "0 8px",
        },
        ".cm-activeLine": {
          backgroundColor: "color-mix(in srgb, var(--text) 5%, transparent)",
        },
        ".cm-activeLineGutter": {
          backgroundColor: "color-mix(in srgb, var(--text) 5%, transparent)",
          color: "var(--text-dim)",
        },
        "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
          backgroundColor: "var(--selection) !important",
        },
        ".cm-selectionMatch": {
          backgroundColor: "color-mix(in srgb, var(--accent) 10%, transparent)",
        },
        ".cm-cursor, .cm-dropCursor": {
          borderLeftColor: "var(--text)",
        },
        ".cm-panels": {
          backgroundColor: "var(--bg-panel)",
          color: "var(--text)",
          fontFamily: "var(--sans)",
        },
        ".cm-panels.cm-panels-top": {
          borderBottom: "1px solid var(--border)",
        },
        ".cm-panels.cm-panels-bottom": {
          borderTop: "1px solid var(--border)",
        },
        ".cm-search": {
          padding: "6px 10px",
          fontSize: "12px",
        },
        ".cm-textfield": {
          backgroundColor: "var(--bg-input)",
          color: "var(--text)",
          border: "1px solid var(--border)",
          borderRadius: "6px",
          padding: "3px 8px",
          fontFamily: "var(--sans)",
          fontSize: "12px",
          outline: "none",
        },
        ".cm-textfield:focus": {
          borderColor: "var(--accent)",
        },
        ".cm-button": {
          backgroundColor: "var(--bg-muted)",
          color: "var(--text)",
          border: "1px solid var(--border)",
          borderRadius: "6px",
          padding: "3px 8px",
          fontSize: "12px",
          cursor: "pointer",
        },
        ".cm-button:hover": {
          backgroundColor: "var(--bg-hover)",
        },
        ".cm-panel label": {
          color: "var(--text-dim)",
          fontSize: "12px",
        },
        ".cm-searchMatch": {
          backgroundColor: "color-mix(in srgb, var(--warn) 18%, transparent)",
        },
        ".cm-searchMatch.cm-searchMatch-selected": {
          backgroundColor: "color-mix(in srgb, var(--accent) 18%, transparent)",
        },
        ".cm-tooltip": {
          backgroundColor: "var(--bg-elevated)",
          color: "var(--text)",
          border: "1px solid var(--border)",
        },
      },
      { dark },
    ),
    syntaxHighlighting(prismHighlightStyle),
  ];
}
