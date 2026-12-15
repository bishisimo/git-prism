import { describe, expect, it } from "vitest";
import {
  buildEntries,
  matchProjects,
  displayParent,
  filterEntries,
  highlightParts,
  matchIndices,
  relativeTime,
} from "./workspaceSwitcher";

const base = {
  open: [
    {
      id: "w1",
      name: "git-prism",
      rootPath: "/u/src/git-prism",
      projectCount: 3,
      dirtyCount: 1,
      projects: [
        { id: "p1", name: "git-prism" },
        { id: "p2", name: "payment-svc" },
      ],
    },
  ],
  activeId: "w1",
  pinned: ["/u/work/infra", "/u/src/git-prism"],
  recent: ["/u/src/git-prism", "/u/work/a/api", "/u/old/api", "/u/work/infra"],
  meta: {
    "/u/work/infra": { name: "infra", lastOpenedAt: 100, projectCount: 5, projectNames: ["terraform", "payment-infra"] },
    "/u/work/a/api": { name: "api", lastOpenedAt: 300, projectCount: 2 },
  },
};

describe("buildEntries", () => {
  it("orders open, pinned, recent and dedupes by path", () => {
    const entries = buildEntries(base);
    expect(entries.map((e) => [e.section, e.path])).toEqual([
      ["open", "/u/src/git-prism"],
      ["pinned", "/u/work/infra"],
      ["recent", "/u/work/a/api"],
      ["recent", "/u/old/api"],
    ]);
    expect(entries[0]).toMatchObject({ current: true, pinned: true, projectCount: 3, dirtyCount: 1 });
  });

  it("falls back to basename and unknown count without meta", () => {
    const old = buildEntries(base).find((e) => e.path === "/u/old/api");
    expect(old).toMatchObject({ name: "api", projectCount: null, lastOpenedAt: null });
  });
});

describe("filterEntries", () => {
  const entries = buildEntries(base);

  it("returns all entries for empty query", () => {
    expect(filterEntries(entries, "  ")).toBe(entries);
  });

  it("ranks name hits above path-only hits", () => {
    const res = filterEntries(entries, "work");
    // 名称里都没有 work，只靠路径命中
    expect(res.map((e) => e.path)).toEqual(expect.arrayContaining(["/u/work/infra", "/u/work/a/api"]));
    const res2 = filterEntries(entries, "inf");
    expect(res2[0].path).toBe("/u/work/infra");
  });

  it("breaks name ties by recency", () => {
    const res = filterEntries(entries, "api");
    expect(res.map((e) => e.path)).toEqual(["/u/work/a/api", "/u/old/api"]);
  });

  it("drops non-matching entries", () => {
    expect(filterEntries(entries, "zzz")).toEqual([]);
  });
});

describe("highlight", () => {
  it("prefers a contiguous substring", () => {
    expect(matchIndices("pri", "git-prism")).toEqual([4, 5, 6]);
  });

  it("falls back to subsequence", () => {
    expect(matchIndices("gp", "git-prism")).toEqual([0, 4]);
    expect(matchIndices("xyz", "git-prism")).toEqual([]);
  });

  it("splits into parts", () => {
    expect(highlightParts("abc", [1])).toEqual([
      { text: "a", hit: false },
      { text: "b", hit: true },
      { text: "c", hit: false },
    ]);
  });
});

describe("displayParent", () => {
  it("abbreviates home", () => {
    expect(displayParent("/Users/me/src/x", "/Users/me")).toBe("~/src");
    expect(displayParent("/Users/me/x", "/Users/me/")).toBe("~");
    expect(displayParent("/opt/x", "/Users/me")).toBe("/opt");
    expect(displayParent("/x", null)).toBe("/");
  });
});

describe("relativeTime", () => {
  const now = 1_000_000_000_000;
  it("formats buckets", () => {
    expect(relativeTime(null, now)).toBe("");
    expect(relativeTime(now - 10_000, now)).toBe("刚刚");
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5 分钟前");
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3 小时前");
    expect(relativeTime(now - 30 * 3_600_000, now)).toBe("昨天");
    expect(relativeTime(now - 3 * 86_400_000, now)).toBe("3 天前");
    expect(relativeTime(now - 14 * 86_400_000, now)).toBe("2 周前");
  });
});

describe("matchProjects", () => {
  const entries = buildEntries(base);

  it("finds projects across open and stored workspaces", () => {
    const hits = matchProjects(entries, "pay");
    expect(hits.map((h) => [h.entry.path, h.project.name, h.project.id])).toEqual([
      ["/u/src/git-prism", "payment-svc", "p2"],
      ["/u/work/infra", "payment-infra", null],
    ]);
  });

  it("skips a project named like its workspace", () => {
    expect(matchProjects(entries, "git-prism")).toEqual([]);
  });

  it("returns nothing for empty query and respects limit", () => {
    expect(matchProjects(entries, "")).toEqual([]);
    expect(matchProjects(entries, "a", 1)).toHaveLength(1);
  });
});
