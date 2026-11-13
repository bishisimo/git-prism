import { describe, expect, it } from "vitest";
import type { ProjectRef } from "../types";
import {
  projectMatchesStatus,
  type ProjectStatusFilter,
} from "./projectStatusFilter";

function project(
  summary: Partial<ProjectRef["summary"]>,
): ProjectRef {
  return {
    id: "p",
    name: "repo",
    path: "/repo",
    isWorktree: false,
    repoKey: "repo",
    branch: "main",
    summary: {
      dirty: false,
      stagedCount: 0,
      unstagedCount: 0,
      conflicted: false,
      ahead: 0,
      behind: 0,
      upstream: "origin/main",
      remoteShort: "origin",
      ...summary,
    },
  };
}

describe("projectMatchesStatus", () => {
  const cases: Array<[ProjectStatusFilter, ProjectRef, boolean]> = [
    ["all", project({}), true],
    ["changed", project({ dirty: true }), true],
    ["changed", project({ ahead: 2 }), false],
    ["sync", project({ ahead: 2 }), true],
    ["sync", project({ behind: 1 }), true],
    ["conflict", project({ conflicted: true }), true],
    ["conflict", project({ op: "rebase" }), true],
    ["conflict", project({ dirty: true }), false],
  ];

  it.each(cases)("filters %s projects", (filter, item, expected) => {
    expect(projectMatchesStatus(item, filter)).toBe(expected);
  });
});
