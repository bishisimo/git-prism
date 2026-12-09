import { describe, expect, it } from "vitest";
import { buildBuckets, cumulative, formatCount } from "./commitStats";

const stat = (date: string, commits = 1, additions = 1, deletions = 0) => ({
  date,
  commits,
  additions,
  deletions,
});

describe("buildBuckets", () => {
  it("fills missing days with zeros for a fixed range ending today", () => {
    const buckets = buildBuckets([stat("2026-03-08", 2, 10, 3)], 7, "2026-03-10", "day");
    expect(buckets.map((b) => b.key)).toEqual([
      "2026-03-04",
      "2026-03-05",
      "2026-03-06",
      "2026-03-07",
      "2026-03-08",
      "2026-03-09",
      "2026-03-10",
    ]);
    expect(buckets[4]).toMatchObject({ commits: 2, additions: 10, deletions: 3 });
    expect(buckets[0]).toMatchObject({ commits: 0, additions: 0, deletions: 0 });
  });

  it("extends the range when a commit date falls outside it", () => {
    const buckets = buildBuckets([stat("2026-03-01"), stat("2026-03-11")], 3, "2026-03-10", "day");
    expect(buckets[0].key).toBe("2026-03-01");
    expect(buckets[buckets.length - 1].key).toBe("2026-03-11");
  });

  it("aggregates into Monday-based weeks", () => {
    // 2026-03-02 是周一，2026-03-08 是周日
    const buckets = buildBuckets(
      [stat("2026-03-02", 1, 5), stat("2026-03-08", 1, 7), stat("2026-03-09", 1, 1)],
      14,
      "2026-03-15",
      "week",
    );
    expect(buckets.map((b) => b.key)).toEqual(["2026-03-02", "2026-03-09"]);
    expect(buckets[0]).toMatchObject({ commits: 2, additions: 12 });
    expect(buckets[1]).toMatchObject({ commits: 1, additions: 1 });
  });

  it("aggregates into months and starts at the first commit for all history", () => {
    const buckets = buildBuckets(
      [stat("2025-11-15"), stat("2026-01-01", 3, 9), stat("2026-01-31", 1, 1)],
      null,
      "2026-02-10",
      "month",
    );
    expect(buckets.map((b) => b.key)).toEqual(["2025-11", "2025-12", "2026-01", "2026-02"]);
    expect(buckets[2]).toMatchObject({ commits: 4, additions: 10 });
    expect(buckets[1].commits).toBe(0);
  });

  it("returns a single empty bucket when there is no data", () => {
    const buckets = buildBuckets([], null, "2026-03-10", "day");
    expect(buckets).toHaveLength(1);
    expect(buckets[0].commits).toBe(0);
  });
});

describe("formatCount", () => {
  it("abbreviates thousands and millions", () => {
    expect(formatCount(999)).toBe("999");
    expect(formatCount(1000)).toBe("1k");
    expect(formatCount(1234)).toBe("1.2k");
    expect(formatCount(12_345)).toBe("12k");
    expect(formatCount(2_500_000)).toBe("2.5M");
    expect(formatCount(-1234)).toBe("-1.2k");
  });
});

describe("cumulative", () => {
  it("accumulates additions, deletions and net growth in order", () => {
    const points = cumulative([
      { label: "a", additions: 10, deletions: 2 },
      { label: "b", additions: 0, deletions: 0 },
      { label: "c", additions: 1, deletions: 20 },
    ]);
    expect(points).toEqual([
      { label: "a", additions: 10, deletions: 2, net: 8 },
      { label: "b", additions: 10, deletions: 2, net: 8 },
      { label: "c", additions: 11, deletions: 22, net: -11 },
    ]);
  });

  it("returns an empty series for no input", () => {
    expect(cumulative([])).toEqual([]);
  });
});
