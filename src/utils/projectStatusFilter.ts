import type { ProjectRef } from "../types";

export type ProjectStatusFilter = "all" | "changed" | "sync" | "conflict";

export function projectMatchesStatus(
  project: ProjectRef,
  filter: ProjectStatusFilter,
): boolean {
  if (filter === "all") return true;
  if (filter === "changed") return project.summary.dirty;
  if (filter === "sync") {
    return project.summary.ahead > 0 || project.summary.behind > 0;
  }
  return (
    project.summary.conflicted ||
    (!!project.summary.op && project.summary.op !== "none")
  );
}
