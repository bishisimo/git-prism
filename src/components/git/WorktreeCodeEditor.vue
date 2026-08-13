<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from "vue";
import { EditorState, Compartment, Prec } from "@codemirror/state";
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  drawSelection,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { bracketMatching, indentOnInput } from "@codemirror/language";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { isDarkTheme } from "../../theme/appearance";
import { languageSupportForPath } from "../../utils/codeMirrorLang";
import { prismEditorTheme } from "../../utils/codeMirrorTheme";

const props = defineProps<{
  modelValue: string;
  path: string | null;
}>();

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const host = ref<HTMLDivElement | null>(null);
let view: EditorView | null = null;
const langCompartment = new Compartment();
const themeCompartment = new Compartment();

function createState(doc: string) {
  return EditorState.create({
    doc,
    extensions: [
      lineNumbers(),
      highlightActiveLineGutter(),
      highlightActiveLine(),
      highlightSpecialChars(),
      history(),
      drawSelection(),
      indentOnInput(),
      bracketMatching(),
      highlightSelectionMatches(),
      EditorState.tabSize.of(2),
      Prec.high(keymap.of([indentWithTab])),
      keymap.of([...searchKeymap, ...historyKeymap, ...defaultKeymap]),
      langCompartment.of(languageSupportForPath(props.path)),
      themeCompartment.of(prismEditorTheme(isDarkTheme.value)),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          emit("update:modelValue", update.state.doc.toString());
        }
      }),
    ],
  });
}

onMounted(() => {
  if (!host.value) return;
  view = new EditorView({
    parent: host.value,
    state: createState(props.modelValue),
  });
  view.focus();
});

onBeforeUnmount(() => {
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
    view?.dispatch({
      effects: langCompartment.reconfigure(languageSupportForPath(path)),
    });
  },
);

watch(isDarkTheme, (dark) => {
  view?.dispatch({
    effects: themeCompartment.reconfigure(prismEditorTheme(dark)),
  });
});

defineExpose({
  focus: () => view?.focus(),
});
</script>

<template>
  <div ref="host" class="cm-host" />
</template>

<style scoped>
.cm-host {
  flex: 1;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}

.cm-host :deep(.cm-editor) {
  height: 100%;
}

.cm-host :deep(.cm-editor.cm-focused) {
  outline: none;
}
</style>
