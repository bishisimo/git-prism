import { computed, ref, watch } from "vue";
import { useAppStore } from "../stores/app";
import { api } from "../api/tauri";
import type { ChangeFileEntry } from "../types";

/** 按当前 ChangeSession 的 source / 选中文件加载 diff 文本。 */
export function useChangeDiff() {
  const store = useAppStore();
  const diffText = ref("");
  const diffLoading = ref(false);
  let reqId = 0;

  const selectedEntry = computed(() => {
    const s = store.changeSession;
    if (!s?.selectedPath) return null;
    return (
      s.files.find(
        (f) =>
          f.path === s.selectedPath &&
          (s.selectedStaged == null || f.staged === s.selectedStaged),
      ) ?? s.files.find((f) => f.path === s.selectedPath) ?? null
    );
  });

  async function loadDiff() {
    const project = store.activeProject;
    const s = store.changeSession;
    const entry = selectedEntry.value;
    const id = ++reqId;
    if (!project || !s || !entry || entry.isDir) {
      // 递增 reqId 会使进行中的请求失效；此处必须清掉 loading，避免切换仓库后一直转圈
      diffText.value = "";
      diffLoading.value = false;
      return;
    }
    diffLoading.value = true;
    const ignoreWs = !!s.ignoreWhitespace;
    try {
      let text = "";
      const src = s.source;
      if (src.kind === "workingTree" || src.kind === "conflict") {
        if (entry.conflicted) {
          const read = await api.readFile(project.path, entry.path);
          text = read.content
            .split("\n")
            .map((l) => ` ${l}`)
            .join("\n");
        } else if (entry.status === "U" && !entry.staged) {
          const read = await api.readFile(project.path, entry.path);
          text = read.content
            .split("\n")
            .map((l) => `+${l}`)
            .join("\n");
        } else {
          text = await api.getDiff(
            project.path,
            entry.path,
            !!entry.staged,
            ignoreWs,
          );
        }
      } else if (src.kind === "commit") {
        text = await api.getCommitFileDiff(
          project.path,
          src.hash,
          entry.path,
          src.parentIndex ?? 0,
          ignoreWs,
        );
      } else if (src.kind === "range") {
        text = await api.getRangeFileDiff(
          project.path,
          src.base,
          src.head,
          entry.path,
          ignoreWs,
        );
      }
      if (id === reqId) diffText.value = text;
    } catch (e) {
      if (id === reqId) diffText.value = String(e);
    } finally {
      if (id === reqId) diffLoading.value = false;
    }
  }

  watch(
    () => [
      store.activeProject?.path,
      store.changeSession?.source,
      store.changeSession?.selectedPath,
      store.changeSession?.selectedStaged,
      store.changeSession?.ignoreWhitespace,
      // 工作区重载时路径/状态可能不变，靠 revision 强制重拉 diff
      store.changeSession?.revision,
    ],
    () => {
      void loadDiff();
    },
    { immediate: true, deep: true },
  );

  return { diffText, diffLoading, selectedEntry, loadDiff };
}

/** 将 ChangeFileEntry 列表转为可导航的文件路径序列（跳过目录）。 */
export function navFiles(files: ChangeFileEntry[], filter: string): ChangeFileEntry[] {
  const q = filter.trim().toLowerCase();
  return files.filter((f) => {
    if (f.isDir) return false;
    if (!q) return true;
    return f.path.toLowerCase().includes(q);
  });
}
