import type { ProjectRef } from "../types";

import { hasUncommittedChanges } from "./projectStatus";

export type ProjectStatusFilter = "all" | "changed" | "sync" | "conflict";

export function projectMatchesStatus(
  project: ProjectRef,
  filter: ProjectStatusFilter,
): boolean {
  if (filter === "all") return true;
  if (filter === "changed") return hasUncommittedChanges(project.summary);
  if (filter === "sync") {
    return project.summary.ahead > 0 || project.summary.behind > 0;
  }
  return (
    project.summary.conflicted ||
    (!!project.summary.op && project.summary.op !== "none")
  );
}
