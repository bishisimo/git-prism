/** Minimal commit shape needed for lane layout (newest first). */
export interface GraphCommit {
  hash: string;
  parents?: string[] | string | null;
}

/** Line segment through one row: top y=0 → bottom y=1 in lane space. */
export interface GraphEdge {
  fromLane: number;
  toLane: number;
}

/** Per-commit graph geometry for the commit list. */
export interface GraphRow {
  hash: string;
  /** Column of the commit node. */
  lane: number;
  /** Columns to reserve for SVG width. */
  laneCount: number;
  /** Connections drawn across this row. */
  edges: GraphEdge[];
}

/** Soft cap so dense histories stay readable in the list gutter. */
export const MAX_GRAPH_LANES = 10;

/** Tip → preferred lane so compare branches keep stable columns. */
export interface GraphTipHint {
  hash: string;
  preferLane: number;
}

function normalizeParents(parents: unknown): string[] {
  if (Array.isArray(parents)) {
    return parents.filter((p): p is string => typeof p === "string" && p.length > 0);
  }
  if (typeof parents === "string" && parents.trim()) {
    return parents.split(/\s+/).filter(Boolean);
  }
  return [];
}

function findLane(active: (string | null)[], hash: string): number {
  return active.findIndex((h) => h === hash);
}

function findFreeLane(active: (string | null)[]): number {
  return active.findIndex((h) => h === null);
}

function allocateLane(
  active: (string | null)[],
  hash: string,
  preferLane?: number,
): number {
  const existing = findLane(active, hash);
  if (existing !== -1) return existing;

  if (
    preferLane !== undefined &&
    preferLane >= 0 &&
    preferLane < MAX_GRAPH_LANES
  ) {
    while (active.length <= preferLane) active.push(null);
    if (active[preferLane] === null) {
      active[preferLane] = hash;
      return preferLane;
    }
  }

  const free = findFreeLane(active);
  if (free !== -1) {
    active[free] = hash;
    return free;
  }

  if (active.length < MAX_GRAPH_LANES) {
    active.push(hash);
    return active.length - 1;
  }

  // Over cap: reuse the last column (graph stays bounded, may overlap rare cases).
  const lane = MAX_GRAPH_LANES - 1;
  active[lane] = hash;
  return lane;
}

function trimTrailingNulls(active: (string | null)[]) {
  while (active.length > 0 && active[active.length - 1] === null) {
    active.pop();
  }
}

/**
 * Assigns lanes and edges for a newest-first commit list using parent hashes.
 * First parent continues the current lane; additional parents open new lanes
 * (merge forks). Pass-through lanes keep vertical continuity between rows.
 * Optional tip hints pin compare/main tips to stable columns when free.
 */
export function layoutCommitGraph(
  commits: GraphCommit[],
  tips?: GraphTipHint[],
): GraphRow[] {
  const preferByHash = new Map<string, number>();
  if (tips) {
    for (const t of tips) {
      if (t.hash && t.preferLane >= 0) preferByHash.set(t.hash, t.preferLane);
    }
  }

  const active: (string | null)[] = [];
  const rows: GraphRow[] = [];

  for (const commit of commits) {
    if (!commit?.hash) continue;
    const lane = allocateLane(active, commit.hash, preferByHash.get(commit.hash));
    const parents = normalizeParents(commit.parents);

    const next: (string | null)[] = active.map((h) => (h === commit.hash ? null : h));
    while (next.length <= lane) next.push(null);
    next[lane] = null;

    const parentLanes: number[] = [];
    for (let i = 0; i < parents.length; i += 1) {
      const parent = parents[i];
      const already = findLane(next, parent);
      if (already !== -1) {
        parentLanes.push(already);
        continue;
      }
      if (i === 0) {
        next[lane] = parent;
        parentLanes.push(lane);
      } else {
        const free = findFreeLane(next);
        if (free !== -1) {
          next[free] = parent;
          parentLanes.push(free);
        } else if (next.length < MAX_GRAPH_LANES) {
          next.push(parent);
          parentLanes.push(next.length - 1);
        } else {
          // Drop extra parent lane when over cap; still draw toward last column.
          parentLanes.push(MAX_GRAPH_LANES - 1);
        }
      }
    }

    const edges: GraphEdge[] = [];
    const seen = new Set<string>();

    const pushEdge = (fromLane: number, toLane: number) => {
      const key = `${fromLane}->${toLane}`;
      if (seen.has(key)) return;
      seen.add(key);
      edges.push({ fromLane, toLane });
    };

    // Pass-through: lanes that still expect the same hash continue straight down.
    for (let i = 0; i < active.length; i += 1) {
      const hash = active[i];
      if (!hash || hash === commit.hash) continue;
      const to = findLane(next, hash);
      if (to !== -1) pushEdge(i, to);
    }

    // Commit → parents (first parent usually same lane; merges diverge).
    for (const toLane of parentLanes) {
      pushEdge(lane, toLane);
    }

    trimTrailingNulls(next);
    active.length = 0;
    active.push(...next);

    const laneCount = Math.max(
      lane + 1,
      1,
      ...edges.flatMap((e) => [e.fromLane + 1, e.toLane + 1]),
    );

    rows.push({
      hash: commit.hash,
      lane,
      laneCount: Math.min(Math.max(laneCount, 1), MAX_GRAPH_LANES),
      edges,
    });
  }

  return rows;
}
