import { describe, expect, it } from "vitest";
import type { BranchInfo } from "../types";
import { buildBranchTree, type BranchNode } from "./branchTree";

function branch(name: string): BranchInfo {
  return {
    name,
    isRemote: true,
    isCurrent: false,
    upstream: null,
    ahead: 0,
    behind: 0,
  };
}

function keysOf(nodes: BranchNode[]): string[] {
  return nodes.flatMap((node) => [node.key, ...keysOf(node.children)]);
}

describe("buildBranchTree", () => {
  it("keeps a remote branch and its same-named child directory both present", () => {
    const tree = buildBranchTree([
      branch("origin/release/1.1"),
      branch("origin/release"),
      branch("origin/main"),
    ]);
    const origin = tree.find((node) => !node.branch && node.path === "origin");
    const releaseBranch = origin?.children.find((node) => node.branch?.name === "origin/release");
    const releaseFolder = origin?.children.find((node) => !node.branch && node.path === "origin/release");

    expect(origin?.key).toBe("folder:origin");
    expect(releaseBranch?.key).toBe("origin/release");
    expect(releaseFolder?.key).toBe("folder:origin/release");
    expect(releaseFolder?.children.map((node) => node.branch?.name)).toEqual(["origin/release/1.1"]);

    const keys = keysOf(tree);
    expect(new Set(keys).size).toBe(keys.length);
  });
});