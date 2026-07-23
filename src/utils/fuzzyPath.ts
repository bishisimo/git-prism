/** 子序列模糊匹配得分；不匹配返回 null。分数越高越好。 */
export function fuzzyScore(query: string, path: string): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  const hay = path.toLowerCase();
  const base = basename(hay);

  const pathScore = scoreSubsequence(q, hay);
  if (pathScore == null) return null;

  const baseScore = scoreSubsequence(q, base);
  // 文件名命中加权，路径靠前略加分
  let score = pathScore;
  if (baseScore != null) score += 40 + baseScore;
  if (hay.startsWith(q) || base.startsWith(q)) score += 20;
  // 更短路径略优
  score -= Math.min(hay.length, 80) * 0.05;
  return score;
}

export function fuzzyFilter(query: string, paths: string[], limit = 80): string[] {
  const q = query.trim();
  if (!q) return [];
  const scored: { path: string; score: number }[] = [];
  for (const path of paths) {
    const score = fuzzyScore(q, path);
    if (score != null) scored.push({ path, score });
  }
  scored.sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path));
  return scored.slice(0, limit).map((s) => s.path);
}

function basename(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

function scoreSubsequence(query: string, hay: string): number | null {
  let qi = 0;
  let score = 0;
  let prev = -2;
  for (let hi = 0; hi < hay.length && qi < query.length; hi++) {
    if (hay[hi] !== query[qi]) continue;
    // 连续匹配加分；路径分隔后匹配加分
    if (hi === prev + 1) score += 5;
    else if (hi === 0 || hay[hi - 1] === "/" || hay[hi - 1] === "." || hay[hi - 1] === "-" || hay[hi - 1] === "_") {
      score += 3;
    } else {
      score += 1;
    }
    prev = hi;
    qi += 1;
  }
  return qi === query.length ? score : null;
}
