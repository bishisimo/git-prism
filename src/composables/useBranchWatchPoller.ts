import { onMounted, onUnmounted, ref, type Ref } from "vue";
import { useAppStore } from "../stores/app";
import { api } from "../api/tauri";
import type { BranchWatch, WatchEvent, WatchRangeSummary } from "../types";
import { watchTipKey } from "../utils/branchWatch";

const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;

/**
 * 按远程分组探测已订阅基线 tip；首次仅写入种子，后续 tip 变化写入通知。
 * tip 变化时会 fetch 并汇总作者 / 近期提交（git 层面，非平台 MR API）。
 */
export function useBranchWatchPoller(opts?: {
  enabled?: Ref<boolean> | (() => boolean);
  intervalMs?: number;
}) {
  const store = useAppStore();
  const probing = ref(false);
  const lastProbeAt = ref<number | null>(null);
  const lastError = ref<string | null>(null);
  let timer: ReturnType<typeof setInterval> | null = null;

  function isEnabled() {
    if (!opts?.enabled) return true;
    return typeof opts.enabled === "function" ? opts.enabled() : opts.enabled.value;
  }

  /**
   * 为每个 remoteKey 选一个本地路径作探测点。
   * 只认 remoteKey 匹配的项目；禁止按 remote 名（如 origin）回退到其它仓库，
   * 否则会把无关项目的 tip / 提交摘要写进当前订阅。
   */
  function probePathFor(remoteKey: string): string | null {
    const projects = store.findProjectsByRemoteKey(remoteKey);
    return projects.find((p) => p.path)?.path ?? null;
  }

  function remoteNameFor(remoteKey: string): string {
    return (
      store.settings.watchedBaselines.find((w) => w.remoteKey === remoteKey)?.remoteName ||
      "origin"
    );
  }

  /**
   * 确认本地路径的主远程就是本次订阅的 remoteKey，避免 stale remoteKey 或路径串库。
   */
  async function resolveProbePath(remoteKey: string): Promise<string | null> {
    const path = probePathFor(remoteKey);
    if (!path) return null;
    try {
      const identity = await api.resolveRemoteIdentity(path);
      if (!identity?.remoteKey || identity.remoteKey !== remoteKey) {
        lastError.value = `探测路径与订阅远程不一致：${path} ≠ ${remoteKey}`;
        return null;
      }
    } catch (e) {
      lastError.value = String(e);
      return null;
    }
    return path;
  }

  async function enrichChangedTips(
    path: string,
    remoteName: string,
    remoteKey: string,
    tips: Record<string, string>,
  ): Promise<Record<string, WatchRangeSummary>> {
    const out: Record<string, WatchRangeSummary> = {};
    for (const [branch, newTip] of Object.entries(tips)) {
      const oldTip = store.settings.watchTips[watchTipKey(remoteKey, branch)];
      if (!oldTip || oldTip === newTip) continue;
      try {
        out[branch] = await api.summarizeWatchUpdate(
          path,
          remoteName,
          branch,
          oldTip,
          newTip,
        );
      } catch (e) {
        lastError.value = String(e);
      }
    }
    return out;
  }

  /** 给历史通知补作者（创建时摘要失败或旧版本无该字段）。 */
  async function backfillSparseEvents(): Promise<void> {
    const sparse = store.sparseWatchEvents();
    if (!sparse.length) return;

    const byKey = new Map<string, WatchEvent[]>();
    for (const ev of sparse) {
      const list = byKey.get(ev.remoteKey) ?? [];
      list.push(ev);
      byKey.set(ev.remoteKey, list);
    }

    for (const [remoteKey, events] of byKey) {
      const remoteName = remoteNameFor(remoteKey);
      const path = await resolveProbePath(remoteKey);
      if (!path) continue;
      for (const ev of events) {
        try {
          const summary = await api.summarizeWatchUpdate(
            path,
            remoteName,
            ev.branch,
            ev.oldTip,
            ev.newTip,
          );
          await store.patchWatchEventSummary(ev.id, summary);
        } catch (e) {
          lastError.value = String(e);
        }
      }
    }
  }

  async function probeNow(): Promise<number> {
    if (!isEnabled() || probing.value) return 0;
    const watches = store.settings.watchedBaselines;
    if (!watches.length && !store.sparseWatchEvents().length) return 0;

    probing.value = true;
    lastError.value = null;
    let totalNew = 0;
    try {
      await store.pruneReadWatchEvents();

      const byRemote = new Map<string, BranchWatch[]>();
      for (const w of watches) {
        const list = byRemote.get(w.remoteKey) ?? [];
        list.push(w);
        byRemote.set(w.remoteKey, list);
      }

      for (const [remoteKey, list] of byRemote) {
        const remoteName = list[0]?.remoteName || "origin";
        const label = list[0]?.label || remoteKey;
        const path = await resolveProbePath(remoteKey);
        if (!path) {
          // 未打开对应本地项目时跳过，避免误用其它仓库的 origin
          continue;
        }
        const branches = [...new Set(list.map((w) => w.branch))];
        try {
          const tips = await api.probeBranchTips(path, remoteName, branches);
          const enrich = await enrichChangedTips(path, remoteName, remoteKey, tips);
          const n = await store.applyProbedTips(remoteKey, label, tips, enrich);
          totalNew += n;
          // enrich 内会 scoped fetch；tip 变化后通知分支列表重读本地 refs
          if (n > 0 || Object.keys(enrich).length > 0) {
            store.bumpRefsRevision();
          }
        } catch (e) {
          lastError.value = String(e);
        }
      }

      await backfillSparseEvents();
      lastProbeAt.value = Date.now();
    } finally {
      probing.value = false;
    }
    return totalNew;
  }

  function start() {
    stop();
    const ms = opts?.intervalMs ?? DEFAULT_INTERVAL_MS;
    timer = setInterval(() => {
      if (isEnabled()) void probeNow();
    }, ms);
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  onMounted(() => {
    start();
    setTimeout(() => {
      if (isEnabled()) void probeNow();
    }, 2500);
  });

  onUnmounted(() => stop());

  return { probing, lastProbeAt, lastError, probeNow, start, stop };
}
