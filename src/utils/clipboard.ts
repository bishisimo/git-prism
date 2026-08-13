/** 读写系统剪贴板。WKWebView 的 Clipboard API 经常不可用，因此优先走 Tauri 原生接口。 */

export async function writeClipboard(text: string): Promise<void> {
  try {
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    await writeText(text);
    return;
  } catch {
    /* 非 Tauri 环境或权限未开时回退 */
  }
  await navigator.clipboard.writeText(text);
}

export async function readClipboard(): Promise<string> {
  try {
    const { readText } = await import("@tauri-apps/plugin-clipboard-manager");
    return await readText();
  } catch {
    /* 非 Tauri 环境或权限未开时回退 */
  }
  try {
    return await navigator.clipboard.readText();
  } catch {
    return "";
  }
}
