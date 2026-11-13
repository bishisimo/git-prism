import { describe, expect, it } from "vitest";
import type { BranchInfo } from "../types";
import { suggestLocalBranchName } from "./branchName";

function branch(name: string, isRemote: boolean): BranchInfo {
  return {
    name,
    isRemote,
    isCurrent: false,
    upstream: null,
    ahead: 0,
    behind: 0,
  };
}

describe("suggestLocalBranchName", () => {
  it("removes only the remote prefix", () => {
    expect(
      suggestLocalBranchName(branch("origin/feature/login", true), []),
    ).toBe("feature/login");
  });

  it("suggests a backup suffix when the local branch already exists", () => {
    const source = branch("origin/release/v2", true);
    expect(
      suggestLocalBranchName(source, [source, branch("release/v2", false)]),
    ).toBe("release/v2-backup");
  });

  it("does not invent a name for a local source", () => {
    expect(suggestLocalBranchName(branch("main", false), [])).toBe("");
  });
});
