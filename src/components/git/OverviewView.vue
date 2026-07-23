<script setup lang="ts">
import { useAppStore } from "../../stores/app";
import type { ProjectRef } from "../../types";

const store = useAppStore();

function statusLabel(p: ProjectRef) {
  const s = p.summary;
  if (s.conflicted) return s.op && s.op !== "none" ? `conflict · ${s.op}` : "conflict";
  if (s.op && s.op !== "none") return s.op;
  if (!s.dirty && !s.ahead && !s.behind) return "clean";
  const parts: string[] = [];
  if (s.dirty) parts.push(`dirty ${s.stagedCount + s.unstagedCount}`);
  if (s.ahead) parts.push(`↑${s.ahead}`);
  if (s.behind) parts.push(`↓${s.behind}`);
  return parts.join(" ");
}

function statusClass(p: ProjectRef) {
  const s = p.summary;
  if (s.conflicted || (s.op && s.op !== "none")) return "danger";
  if (!s.dirty && !s.ahead && !s.behind) return "ok";
  if (s.dirty || s.ahead) return "warn";
  return "sync";
}

function openProject(id: string) {
  store.selectProject(id);
}
</script>

<template>
  <div v-if="store.activeWorkspace" class="overview">
    <header class="head">
      <h2>Workspace 总览 · {{ store.activeWorkspace.name }}</h2>
      <p class="sub">{{ store.activeWorkspace.rootPath }}</p>
    </header>
    <table>
      <thead>
        <tr>
          <th>Project</th>
          <th>Branch</th>
          <th>Status</th>
          <th>Path</th>
        </tr>
      </thead>
      <tbody>
        <tr
          v-for="p in store.activeWorkspace.projects"
          :key="p.id"
          @click="openProject(p.id)"
        >
          <td><strong>{{ p.name }}</strong></td>
          <td class="mono">{{ p.branch || "—" }}</td>
          <td>
            <span class="pill" :class="statusClass(p)">
              {{ statusLabel(p) }}
            </span>
          </td>
          <td class="mono dim">{{ p.path }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.overview {
  flex: 1;
  overflow: auto;
  padding: 28px 32px;
  background: var(--bg-panel);
}

.head {
  margin-bottom: 18px;
}

h2 {
  margin: 0 0 6px;
  font-size: 18px;
  letter-spacing: -0.01em;
}

.sub {
  margin: 0;
  color: var(--text-dim);
  font-size: 13px;
  font-family: var(--mono);
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}

th {
  text-align: left;
  font-size: 11px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--text-faint);
  font-weight: 600;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--bg-muted);
}

td {
  padding: 11px 12px;
  border-bottom: 1px solid var(--border);
  cursor: pointer;
}

tbody tr:last-child td {
  border-bottom: none;
}

tr:hover td {
  background: var(--bg-hover);
}

.mono {
  font-family: var(--mono);
  font-size: 12px;
}

.dim {
  color: var(--text-faint);
}

.pill {
  display: inline-flex;
  font-size: 12px;
  font-weight: 500;
  padding: 2px 8px;
  border-radius: 4px;
  background: var(--warn-soft);
  color: var(--warn);
}

.pill.ok {
  background: var(--ok-soft);
  color: var(--ok);
}

.pill.warn {
  background: var(--warn-soft);
  color: var(--warn);
}

.pill.danger {
  background: #fceaea;
  color: var(--danger);
}

.pill.sync {
  background: var(--bg-muted);
  color: var(--text-dim);
}
</style>
