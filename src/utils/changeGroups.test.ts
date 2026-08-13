import { describe, expect, it } from "vitest";
import {
  buildChangeTree,
  countFiles,
  flattenChangeTree,
} from "./changeGroups";
import type { ChangeFile } from "../types";

function file(path: string, extra: Partial<ChangeFile> = {}): ChangeFile {
  return { path, status: "M", staged: false, ...extra };
}

describe("buildChangeTree", () => {
  it("builds nested dirs and fileCount", () => {
    const tree = buildChangeTree([
      file("src/a.ts"),
      file("src/b.ts"),
      file("docs/readme.md"),
    ]);
    expect(tree.map((n) => n.name).sort()).toEqual(["docs", "src"]);
    const src = tree.find((n) => n.name === "src")!;
    expect(src.fileCount).toBe(2);
    expect(countFiles(src)).toBe(2);
    expect(src.children.map((c) => c.name).sort()).toEqual(["a.ts", "b.ts"]);
  });

  it("handles leaf directories", () => {
    const tree = buildChangeTree([file("config/", { status: "U", isDir: true })]);
    expect(tree).toHaveLength(1);
    expect(tree[0]!.isDir).toBe(true);
    expect(tree[0]!.fileCount).toBe(0);
  });
});

describe("flattenChangeTree", () => {
  it("respects collapsed dirs", () => {
    const tree = buildChangeTree([file("src/a.ts"), file("src/nested/b.ts")]);
    const open = flattenChangeTree(tree, {});
    expect(open.some((r) => r.kind === "file" && r.name === "a.ts")).toBe(true);
    expect(open.some((r) => r.kind === "file" && r.name === "b.ts")).toBe(true);

    const closed = flattenChangeTree(tree, { src: true });
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ kind: "dir", name: "src", collapsed: true });
  });
});
