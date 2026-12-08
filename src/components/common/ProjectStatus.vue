<script setup lang="ts">
import { computed } from 'vue';
import type { ProjectGitSummary } from '../../types';
import { projectStatuses } from '../../utils/projectStatus';
const props = defineProps<{ summary: ProjectGitSummary; compact?: boolean }>();
const statuses = computed(() => projectStatuses(props.summary));
</script>
<template>
  <span class="project-statuses" :class="{ compact }">
    <span v-for="s in statuses" :key="s.label" :class="s.tone" :title="s.label" :aria-label="s.label">{{ compact ? s.short : s.label }}</span>
  </span>
</template>
<style scoped>
.project-statuses { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 10px; font-size: 12px; }
.compact { gap: 5px; font: 11px var(--sans); justify-content: flex-end; }
.compact .changed, .compact .conflict { padding: 1px 5px; border-radius: 3px; font-weight: 600; white-space: nowrap; }
.compact .changed { background: var(--warn-soft); }
.compact .conflict { background: var(--danger-soft); }
.changed { color: var(--status-changed); }
.outgoing { color: var(--status-outgoing); }
.incoming { color: var(--status-incoming); }
.conflict { color: var(--danger); }
.unknown { color: var(--warn); }
.clean { color: var(--ok); }
</style>
