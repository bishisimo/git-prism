import { describe, expect, it } from "vitest";
import { groupFetchTargets, runWorkspaceFetch, type WorkspaceFetchTarget } from "./workspaceFetch";

function target(id: string, repoKey: string): WorkspaceFetchTarget {
  return { id, name: id, path: `/work/${id}`, repoKey };
}

describe("groupFetchTargets", () => {
  it("shares one fetch across worktrees of the same repository", () => {
    const groups = groupFetchTargets([
      target("a", "repo"),
      target("b", "repo"),
      target("c", "other"),
    ]);
    expect(groups.map((group) => group.map((item) => item.id))).toEqual([["a", "b"], ["c"]]);
  });
});

describe("runWorkspaceFetch", () => {
  it("limits how many repositories fetch at once and reports each project", async () => {
    let active = 0;
    let maxActive = 0;
    const seen: string[] = [];
    const projects = ["a", "b", "c", "d"].map((id) => target(id, id));

    const items = await runWorkspaceFetch(
      projects,
      async (path) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 20));
        active -= 1;
        seen.push(path);
      },
      () => {},
      { concurrency: 2 },
    );

    expect(maxActive).toBe(2);
    expect(seen).toHaveLength(4);
    expect(items.map((item) => item.status)).toEqual(["done", "done", "done", "done"]);
  });

  it("fetches a shared repository once and fails every worktree together", async () => {
    const calls: string[] = [];
    const progress: string[] = [];
    const items = await runWorkspaceFetch(
      [target("wt1", "repo"), target("wt2", "repo"), target("other", "other")],
      async (path) => {
        calls.push(path);
        if (path.endsWith("/wt1")) throw new Error("无法连接远程");
      },
      (next) => {
        progress.push(next.map((item) => item.status).join(","));
      },
      { concurrency: 1 },
    );

    expect(calls).toEqual(["/work/wt1", "/work/other"]);
    expect(items.find((item) => item.id === "wt1")).toMatchObject({
      status: "failed",
      error: "无法连接远程",
    });
    expect(items.find((item) => item.id === "wt2")?.status).toBe("failed");
    expect(items.find((item) => item.id === "other")?.status).toBe("done");
    expect(progress.some((line) => line.includes("running"))).toBe(true);
  });
});
