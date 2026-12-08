import { onMounted, onUnmounted, type Ref } from "vue";
import { getCurrentWindow } from "@tauri-apps/api/window";

/**
 * 窗口重新获得焦点时触发刷新（用于工作区变更在外部编辑器改完后同步）。
 * `enabled` 为 false 时忽略焦点事件；连续触发会 debounce。
 */
export function useAutoRefreshOnFocus(
  refresh: () => void | Promise<void>,
  opts?: { enabled?: Ref<boolean> | (() => boolean); debounceMs?: number },
) {
  const debounceMs = opts?.debounceMs ?? 200;
  let unlisten: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inflight = false;
  let disposed = false;

  function isEnabled() {
    if (!opts?.enabled) return true;
    return typeof opts.enabled === "function"
      ? opts.enabled()
      : opts.enabled.value;
  }

  async function run() {
    if (disposed || !isEnabled() || inflight) return;
    inflight = true;
    try {
      await refresh();
    } finally {
      inflight = false;
    }
  }

  function schedule() {
    if (!isEnabled()) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void run();
    }, debounceMs);
  }

  onMounted(() => {
    void getCurrentWindow()
      .onFocusChanged(({ payload: focused }) => {
        if (focused) schedule();
      })
      .then((fn) => {
        if (disposed) fn();
        else unlisten = fn;
      })
      .catch(() => {
        if (disposed) return;
        // 非 Tauri 环境：用 visibility 兜底
        const onVis = () => {
          if (document.visibilityState === "visible") schedule();
        };
        document.addEventListener("visibilitychange", onVis);
        unlisten = () => document.removeEventListener("visibilitychange", onVis);
      });
  });

  onUnmounted(() => {
    disposed = true;
    if (timer) clearTimeout(timer);
    unlisten?.();
  });
}
