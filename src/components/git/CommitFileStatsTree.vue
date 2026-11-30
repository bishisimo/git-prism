<script setup lang="ts">
import { NIcon } from 'naive-ui';
import { DocumentOutline, FolderOutline } from '@vicons/ionicons5';
import type { CommitFileNode } from '../../utils/commitFileStats';
defineProps<{ nodes: CommitFileNode[] }>();
</script>

<template>
  <ul class="stats-tree">
    <li v-for="node in nodes" :key="node.path">
      <details v-if="!node.file" open>
        <summary :title="node.path">
          <span class="arrow" aria-hidden="true">▸</span>
          <NIcon :component="FolderOutline" class="folder-icon" :size="14" />
          <span class="name">{{ node.name }}</span>
        </summary>
        <CommitFileStatsTree :nodes="node.children" />
      </details>
      <div v-else class="file-row" :title="node.file.oldPath ? `${node.file.oldPath} → ${node.path}` : node.path">
        <NIcon :component="DocumentOutline" class="file-icon" :size="14" />
        <span class="name">{{ node.name }}<span v-if="node.file.oldPath" class="renamed"> · 重命名</span></span>
        <span v-if="node.file.additions === null" class="binary">二进制</span>
        <span v-else class="counts" :aria-label="`新增 ${node.file.additions} 行，删除 ${node.file.deletions} 行`">
          <span class="added">+{{ node.file.additions }}</span>
          <span class="deleted">−{{ node.file.deletions }}</span>
        </span>
      </div>
    </li>
  </ul>
</template>

<style scoped>
.stats-tree { list-style: none; margin: 0; padding: 0; min-width: 0; font: 12px var(--mono); }
.stats-tree .stats-tree { margin-left: 14px; padding-left: 3px; border-left: 1px solid var(--border); }
summary, .file-row { display: flex; align-items: center; gap: 6px; min-height: 28px; padding: 2px 8px; min-width: 0; box-sizing: border-box; }
summary { cursor: pointer; list-style: none; color: var(--text-dim); }
summary::-webkit-details-marker { display: none; }
summary:hover, .file-row:hover { background: var(--bg-hover); }
summary:focus-visible { outline: 1px solid var(--accent); outline-offset: -1px; }
.arrow { width: 10px; flex-shrink: 0; color: var(--text-faint); }
details[open] > summary > .arrow { transform: rotate(90deg); }
.folder-icon { color: var(--folder); flex-shrink: 0; }
.file-icon { color: var(--text-faint); flex-shrink: 0; margin-left: 16px; }
.name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; }
.counts { display: flex; gap: 10px; flex-shrink: 0; font-variant-numeric: tabular-nums; }
.added { color: var(--ok); }
.deleted { color: var(--danger); }
.binary, .renamed { color: var(--text-faint); font: 11px var(--sans); }
.binary { flex-shrink: 0; }
</style>
