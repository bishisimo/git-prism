<script setup lang="ts">
import { onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from "vue";
import { EditorState, Compartment, Prec, EditorSelection, StateField, StateEffect } from "@codemirror/state";
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  drawSelection,
  Decoration,
} from "@codemirror/view";
import type { DecorationSet } from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { bracketMatching, indentOnInput } from "@codemirror/language";
import {
  highlightSelectionMatches,
  openSearchPanel,
  searchKeymap,
} from "@codemirror/search";
import { isDarkTheme } from "../../theme/appearance";
import { languageSupportForPath } from "../../utils/codeMirrorLang";
import { prismEditorTheme } from "../../utils/codeMirrorTheme";
import {
  handleClipboardEvent,
  worktreeClipboard,
} from "../../utils/codeMirrorClipboard";
import {
  blameGutter,
  colorForCommit,
  findBlameRange,
} from "../../utils/codeMirrorBlame";
import type { BlameCommitInfo, BlamePayload } from "../../types";

const props = defineProps<{
  modelValue: string;
  path: string | null;
  readonly?: boolean;
  blame?: BlamePayload | null;
  jumpLine?: number | null;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
  lineRange: [range: { start: number; end: number } | null];
}>();

const host = ref<HTMLDivElement | null>(null);
let view: EditorView | null = null;
const langCompartment = new Compartment();
const themeCompartment = new Compartment();
const readOnlyCompartment = new Compartment();
const blameCompartment = new Compartment();

type BlameHover = {
  info: BlameCommitInfo;
  shortCommit: string;
  color: string;
  top: number;
  left: number;
};

const blameHover = ref<BlameHover | null>(null);
const lineRange = ref<{ start: number; end: number } | null>(null);
let selectingLines = false;
let selAnchor = 0;

const setLineRangeEffect = StateEffect.define<{ start: number; end: number } | null>();

const lineRangeField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(deco, tr) {
    for (const e of tr.effects) {
      if (e.is(setLineRangeEffect)) {
        if (!e.value) return Decoration.none;
        const { start, end } = e.value;
        const doc = tr.state.doc;
        const marks = [];
        for (let n = start; n <= end; n++) {
          if (n < 1 || n > doc.lines) continue;
          marks.push(Decoration.line({ class: "cm-line-range" }).range(doc.line(n).from));
        }
        return Decoration.set(marks);
      }
    }
    return deco.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

function emitLineRange(next: { start: number; end: number } | null) {
  lineRange.value = next;
  emit("lineRange", next);
  view?.dispatch({ effects: setLineRangeEffect.of(next) });
}

function lineAtY(event: MouseEvent): number | null {
  if (!view) return null;
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
  if (pos == null) return null;
  return view.state.doc.lineAt(pos).number;
}

function onLineSelMove(event: MouseEvent) {
  if (!selectingLines) return;
  const n = lineAtY(event);
  if (n == null) return;
  const start = Math.min(selAnchor, n);
  const end = Math.max(selAnchor, n);
  emitLineRange({ start, end });
}

function onLineSelUp() {
  selectingLines = false;
  window.removeEventListener("mousemove", onLineSelMove);
  window.removeEventListener("mouseup", onLineSelUp);
}

function onBlameHover(lineNo: number, event: MouseEvent) {
  const payload = props.blame;
  if (!payload) {
    blameHover.value = null;
    return;
  }
  const range = findBlameRange(payload.ranges, lineNo);
  if (!range) {
    blameHover.value = null;
    return;
  }
  const info = payload.commits[range.commit];
  if (!info) {
    blameHover.value = null;
    return;
  }
  const el = event.currentTarget as HTMLElement;
  const rect = el.getBoundingClientRect();
  blameHover.value = {
    info,
    shortCommit: info.shortCommit,
    color: colorForCommit(range.commit),
    top: rect.top,
    left: rect.right + 8,
  };
}

function editExtensions(readonly: boolean) {
  if (readonly) {
    return [
      EditorState.readOnly.of(true),
      keymap.of([...searchKeymap, ...defaultKeymap]),
    ];
  }
  return [
    EditorState.readOnly.of(false),
    history(),
    indentOnInput(),
    bracketMatching(),
    Prec.high(keymap.of([indentWithTab])),
    keymap.of([...searchKeymap, ...historyKeymap, ...defaultKeymap]),
  ];
}

function blameExt() {
  if (!props.blame) return [];
  return blameGutter(props.blame, onBlameHover, () => {
    blameHover.value = null;
  });
}

function scrollToLine(lineNo: number) {
  if (!view || lineNo < 1) return;
  const n = Math.min(lineNo, view.state.doc.lines);
  const line = view.state.doc.line(n);
  view.dispatch({
    selection: EditorSelection.cursor(line.from),
    effects: EditorView.scrollIntoView(line.from, { y: "center" }),
  });
}

function createState(doc: string) {
  return EditorState.create({
    doc,
    extensions: [
      lineNumbers({
        domEventHandlers: {
          mousedown(_view, line, event) {
            const e = event as MouseEvent;
            if (e.button !== 0 || !props.readonly) return false;
            e.preventDefault();
            const n = _view.state.doc.lineAt(line.from).number;
            selectingLines = true;
            selAnchor = n;
            emitLineRange({ start: n, end: n });
            window.addEventListener("mousemove", onLineSelMove);
            window.addEventListener("mouseup", onLineSelUp);
            return true;
          },
        },
      }),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      highlightSpecialChars(),
      drawSelection(),
      worktreeClipboard(),
      highlightSelectionMatches(),
      EditorState.tabSize.of(2),
      lineRangeField,
      langCompartment.of(languageSupportForPath(props.path)),
      themeCompartment.of(prismEditorTheme(isDarkTheme.value)),
      readOnlyCompartment.of(editExtensions(!!props.readonly)),
      blameCompartment.of(blameExt()),
      EditorView.updateListener.of((update) => {
        if (update.docChanged && !props.readonly) {
          emit("update:modelValue", update.state.doc.toString());
        }
      }),
    ],
  });
}

/** KeepAlive 停用后不再响应全局 copy/cut/paste。 */
let pageActive = true;

function isTextField(el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
}

/** 事件落在本编辑器正文时才拦截；input/textarea 与搜索面板交给页面剪贴板。 */
function editorOwnsClipboard(target: EventTarget | null): boolean {
  if (!view || !pageActive) return false;
  const active = document.activeElement;
  const field = isTextField(target) ? target : isTextField(active) ? active : null;
  if (field && (!view.dom.contains(field) || field.closest(".cm-panel"))) return false;
  if (target instanceof Node && view.dom.contains(target)) {
    if (target instanceof Element && target.closest(".cm-panel")) return false;
    return true;
  }
  if (active instanceof Node && view.dom.contains(active)) {
    if (active instanceof Element && active.closest(".cm-panel")) return false;
    return true;
  }
  return false;
}

function onDocClipboard(e: Event) {
  if (!view || !editorOwnsClipboard(e.target)) return;
  const kind = e.type as "copy" | "cut" | "paste";
  if (kind !== "copy" && kind !== "cut" && kind !== "paste") return;
  if (handleClipboardEvent(view, e as ClipboardEvent, kind)) {
    e.stopImmediatePropagation();
  }
}

onMounted(() => {
  if (!host.value) return;
  pageActive = true;
  view = new EditorView({
    parent: host.value,
    state: createState(props.modelValue),
  });
  document.addEventListener("copy", onDocClipboard, true);
  document.addEventListener("cut", onDocClipboard, true);
  document.addEventListener("paste", onDocClipboard, true);
  if (!props.readonly) view.focus();
  if (props.jumpLine) scrollToLine(props.jumpLine);
});

onActivated(() => {
  pageActive = true;
  view?.requestMeasure();
});

onDeactivated(() => {
  pageActive = false;
});

onBeforeUnmount(() => {
  pageActive = false;
  document.removeEventListener("copy", onDocClipboard, true);
  document.removeEventListener("cut", onDocClipboard, true);
  document.removeEventListener("paste", onDocClipboard, true);
  onLineSelUp();
  view?.destroy();
  view = null;
});

watch(
  () => props.modelValue,
  (value) => {
    if (!view) return;
    if (value === view.state.doc.toString()) return;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: value },
    });
  },
);

watch(
  () => props.path,
  (path) => {
    emitLineRange(null);
    view?.dispatch({
      effects: langCompartment.reconfigure(languageSupportForPath(path)),
    });
  },
);

watch(
  () => props.readonly,
  (readonly) => {
    view?.dispatch({
      effects: readOnlyCompartment.reconfigure(editExtensions(!!readonly)),
    });
    if (!readonly) view?.focus();
  },
);

watch(
  () => props.blame,
  () => {
    blameHover.value = null;
    view?.dispatch({
      effects: blameCompartment.reconfigure(blameExt()),
    });
  },
);

watch(
  () => props.jumpLine,
  (line) => {
    if (line) scrollToLine(line);
  },
);

watch(isDarkTheme, (dark) => {
  view?.dispatch({
    effects: themeCompartment.reconfigure(prismEditorTheme(dark)),
  });
});

defineExpose({
  focus: () => view?.focus(),
  scrollToLine,
  openSearch: () => {
    if (view) openSearchPanel(view);
  },
});
</script>

<template>
  <div ref="host" class="cm-host" :class="{ readonly }" />
  <Teleport to="body">
    <div
      v-if="blameHover"
      class="blame-pop"
      :style="{ top: `${blameHover.top}px`, left: `${blameHover.left}px` }"
    >
      <div class="blame-pop-meta">
        <span class="blame-swatch" :style="{ background: blameHover.color }" />
        <strong>{{ blameHover.info.author }}</strong>
        <span>{{ blameHover.info.time }}</span>
        <span class="hash">{{ blameHover.shortCommit }}</span>
      </div>
      <div class="blame-pop-summary">{{ blameHover.info.summary }}</div>
    </div>
  </Teleport>
</template>

<style scoped>
.cm-host {
  flex: 1;
  min-height: 0;
  height: 100%;
  overflow: hidden;
  user-select: text;
  -webkit-user-select: text;
}

.cm-host :deep(.cm-editor) {
  height: 100%;
}

.cm-host :deep(.cm-editor.cm-focused) {
  outline: none;
}

.cm-host.readonly :deep(.cm-lineNumbers) {
  cursor: ns-resize;
}

.cm-host :deep(.cm-lineNumbers .cm-gutterElement) {
  min-width: 44px;
  padding: 0 8px;
}

.cm-host :deep(.cm-blame-gutter) {
  min-width: 108px;
  color: var(--text-dim);
  font-size: 11px;
}

.cm-host :deep(.cm-blame-mark) {
  display: inline-block;
  box-sizing: border-box;
  width: 100%;
  padding-left: 6px;
  border-left: 3px solid transparent;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: inherit;
}

.cm-host :deep(.cm-line-range) {
  background: color-mix(in srgb, var(--accent) 10%, transparent);
}

.blame-pop {
  position: fixed;
  z-index: 4000;
  max-width: 360px;
  padding: 8px 10px;
  border-radius: var(--radius);
  background: var(--bg-elevated);
  color: var(--text);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-elevated);
  pointer-events: none;
}

.blame-pop-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  margin-bottom: 4px;
  font-size: 12px;
}

.blame-swatch {
  width: 10px;
  height: 10px;
  border-radius: 2px;
  flex-shrink: 0;
}

.blame-pop-meta .hash {
  font-family: var(--mono);
  opacity: 0.85;
}

.blame-pop-summary {
  font-size: 12.5px;
  line-height: 1.4;
  white-space: normal;
}
</style>
