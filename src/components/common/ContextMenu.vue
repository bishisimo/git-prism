<script setup lang="ts">
import { onBeforeUnmount, watch } from "vue";
import { NDropdown, type DropdownOption } from "naive-ui";

const props = defineProps<{ show: boolean; x: number; y: number; options: DropdownOption[] }>();
const emit = defineEmits<{ 'update:show': [value: boolean]; select: [key: string | number] }>();
let anchor: HTMLElement | null = null;
// Use the built-in scroll container so submenus are teleported outside its clipping area.
function menuProps() { return { style: 'max-height: calc(100vh - 16px); max-width: min(360px, calc(100vw - 16px));' }; }
function close() { emit('update:show', false); }
function keydown(event: KeyboardEvent) {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  close();
  anchor?.focus({ preventScroll: true });
}
watch(() => props.show, (show) => {
  if (show) {
    anchor = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    window.addEventListener('keydown', keydown);
    window.addEventListener('resize', close);
  } else {
    window.removeEventListener('keydown', keydown);
    window.removeEventListener('resize', close);
  }
});
onBeforeUnmount(() => {
  window.removeEventListener('keydown', keydown);
  window.removeEventListener('resize', close);
});
function select(key: string | number) { close(); emit('select', key); }
</script>
<template>
  <NDropdown :show="show" :x="x" :y="y" :options="options" trigger="manual" placement="bottom-start"
    scrollable
    :menu-props="menuProps"
    @clickoutside="close" @update:show="emit('update:show', $event)" @select="select" />
</template>
