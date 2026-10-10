/** 规范化路径以便比较（统一 `/`，去掉末尾分隔符）。 */
export function normalizePath(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/$/, "");
}

export function pathBasename(p: string): string {
  const n = normalizePath(p);
  const i = n.lastIndexOf("/");
  return i >= 0 ? n.slice(i + 1) : n || p;
}

export function isUnderRoot(root: string, full: string): boolean {
  const r = normalizePath(root);
  const f = normalizePath(full);
  return f === r || f.startsWith(`${r}/`);
}
