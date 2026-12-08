import { onMounted, onUnmounted, watch } from 'vue';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { useAppStore } from '../stores/app';

/** Native invalidation, bounded refresh queue, and low-frequency reconciliation. */
export function useProjectStatusWatch() {
  const store = useAppStore();
  const pending = new Set<string>();
  let disposed = false;
  let running = false;
  let unlisten: UnlistenFn | undefined;
  let stopWatch: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let registration = Promise.resolve();
  let registered = new Set<string>();
  let listenerFailed = false;
  const paths = () => store.activeWorkspace?.projects.map(p => p.path) ?? [];

  async function flush() {
    if (running || disposed || document.visibilityState !== 'visible') return;
    running = true;
    try {
      while (pending.size && !disposed && document.visibilityState === 'visible') {
        const batch = [...pending];
        pending.clear();
        await store.refreshProjectSummaries(batch);
      }
    } finally { running = false; }
  }
  function enqueue(changed: string[]) {
    const current = new Set(paths());
    for (const path of changed) if (current.has(path)) pending.add(path);
    void flush();
  }
  function register(next: string[]) {
    // Serial registration prevents slow old subscriptions replacing newer ones.
    registration = registration.then(async () => {
      if (disposed) return;
      try {
        const failed = await invoke<string[]>('watch_projects', { paths: next });
        if (failed?.length) console.warn("Projects without filesystem watch", failed);
        if (next.some(path => !registered.has(path))) enqueue(next);
        registered = new Set(next);
      } catch (error) {
        console.warn('Project filesystem watch unavailable; using reconciliation', error);
      }
    });
  }
  async function reconcile() {
    if (disposed) return;
    if (document.visibilityState === 'visible') {
      enqueue(paths());
      if (listenerFailed) await subscribe();
      register(paths()); // Incremental backend health check also rebuilds failed watchers.
    }
    if (!disposed) timer = setTimeout(reconcile, 60_000);
  }
  function visible() {
    if (document.visibilityState === 'visible') enqueue(paths());
  }
  async function subscribe() {
    try {
      const off = await listen<string[]>('project-files-changed', event => { store.invalidateProjectFiles(event.payload); enqueue(event.payload); });
      if (disposed) { off(); return; }
      unlisten?.();
      unlisten = off;
      listenerFailed = false;
    } catch (error) {
      listenerFailed = true;
      console.warn('Project watch event listener unavailable', error);
    }
  }
  onMounted(async () => {
    await subscribe();
    if (disposed) return;
    stopWatch = watch(() => JSON.stringify(paths()), () => {
      pending.clear();
      register(paths());
    }, { immediate: true });
    document.addEventListener('visibilitychange', visible);
    if (!disposed) timer = setTimeout(reconcile, 60_000);
  });
  onUnmounted(() => {
    disposed = true;
    clearTimeout(timer);
    stopWatch?.();
    unlisten?.();
    document.removeEventListener('visibilitychange', visible);
    pending.clear();
    // Finish outstanding registration before releasing its handles.
    void registration.then(() => invoke('watch_projects', { paths: [] })).catch(() => {});
  });
}
