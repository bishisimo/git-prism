import { describe, expect, it } from "vitest";
import { fuzzyFilter, fuzzyScore } from "./fuzzyPath";

describe("fuzzyFilter", () => {
  it("ranks basename prefix above nested path containing the query", () => {
    const ranked = fuzzyFilter("inf", [
      "fix/infrawaves/aaa",
      "fix/infrawaves/bbb",
      "main",
      "infrawave",
      "feature/other",
    ]);
    expect(ranked[0]).toBe("infrawave");
    expect(ranked.indexOf("infrawave")).toBeLessThan(ranked.indexOf("fix/infrawaves/aaa"));
  });

  it("prefers shorter basename prefix over longer nested segment prefix", () => {
    const ranked = fuzzyFilter("inf", ["fix/infrawave", "infrawave"]);
    expect(ranked[0]).toBe("infrawave");
  });

  it("returns empty for blank query", () => {
    expect(fuzzyFilter("  ", ["a", "b"])).toEqual([]);
  });
});

describe("fuzzyScore", () => {
  it("scores contiguous segment prefix higher than sparse subsequence", () => {
    const contiguous = fuzzyScore("inf", "infrawave");
    const nested = fuzzyScore("inf", "fix/infrawaves/aaa");
    expect(contiguous).not.toBeNull();
    expect(nested).not.toBeNull();
    expect(contiguous!).toBeGreaterThan(nested!);
  });

  it("rewards path-segment prefix matches", () => {
    const withSeg = fuzzyScore("feat", "feat/login");
    const midSeg = fuzzyScore("feat", "prefixfeat/login");
    expect(withSeg).not.toBeNull();
    expect(midSeg).not.toBeNull();
    expect(withSeg!).toBeGreaterThan(midSeg!);
  });
});
