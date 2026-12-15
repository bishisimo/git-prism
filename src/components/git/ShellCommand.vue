<script setup lang="ts">
/** 按命令、参数、选项等分色展示一段 shell 命令。 */
import { computed } from "vue";
import { tokenizeShell } from "../../utils/shellTokens";

const props = defineProps<{ command: string }>();

const tokens = computed(() => tokenizeShell(props.command));
</script>

<template>
  <span class="shell-cmd"><span
    v-for="(t, i) in tokens"
    :key="i"
    :class="t.kind === 'space' ? undefined : `tok-${t.kind}`"
  >{{ t.text }}</span></span>
</template>

<style scoped>
.shell-cmd {
  font-family: var(--mono);
  color: var(--text-dim);
}

.tok-program {
  color: var(--text);
  font-weight: 600;
}

.tok-env {
  color: var(--text-faint);
}

.tok-flag {
  color: var(--info);
}

.tok-string {
  color: var(--warn);
}

.tok-op {
  color: var(--text-faint);
  font-weight: 600;
}
</style>
