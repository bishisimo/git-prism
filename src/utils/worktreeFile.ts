import type { WorktreeFileFingerprint, WorktreeFileRead } from "../types";

/** 与后端 `FILE_STALE_PREFIX` 对齐，条件写冲突时错误字符串带此前缀。 */
export const FILE_STALE_PREFIX = "FILE_STALE:";

export function fingerprintOf(read: WorktreeFileRead): WorktreeFileFingerprint {
  return { mtimeMs: read.mtimeMs, size: read.size };
}

export function fingerprintsEqual(
  a: WorktreeFileFingerprint | null | undefined,
  b: WorktreeFileFingerprint | null | undefined,
): boolean {
  if (!a || !b) return false;
  return a.mtimeMs === b.mtimeMs && a.size === b.size;
}

export function isFileStaleError(err: unknown): boolean {
  return String(err).includes(FILE_STALE_PREFIX);
}

/** 去掉 FILE_STALE: 前缀后的可读说明。 */
export function fileStaleMessage(err: unknown): string {
  const raw = String(err);
  const i = raw.indexOf(FILE_STALE_PREFIX);
  if (i < 0) return raw;
  return raw.slice(i + FILE_STALE_PREFIX.length) || "文件已被外部修改";
}
