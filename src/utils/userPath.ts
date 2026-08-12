import { homeDir, join } from "@tauri-apps/api/path";

/** 展开路径中的 `~` / `~/…`（系统文件夹选择器需要绝对路径）。 */
export async function expandUserPath(path: string): Promise<string> {
  const t = path.trim();
  if (!t) return t;
  if (t === "~") return homeDir();
  if (t.startsWith("~/") || t.startsWith("~\\")) {
    const home = await homeDir();
    return join(home, t.slice(2));
  }
  return t;
}

/** 新建 Workspace 弹窗预填的父目录：最近使用优先，否则用设置中的默认值。 */
export function preferredWorkspaceParent(settings: {
  lastWorkspaceParent?: string;
  defaultWorkspaceParent?: string;
}): string {
  const last = settings.lastWorkspaceParent?.trim();
  if (last) return last;
  const def = settings.defaultWorkspaceParent?.trim();
  return def || "~/workspaces";
}
