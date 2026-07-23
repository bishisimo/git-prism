import type { ChangeCapabilities, ChangeSource } from "../types";

/** 由 ChangeSource 推导 ChangeBrowser 可用能力。 */
export function capabilitiesFor(source: ChangeSource): ChangeCapabilities {
  switch (source.kind) {
    case "workingTree":
      return {
        canStage: true,
        canDiscard: true,
        canCommit: true,
        canMarkResolved: false,
        canContinueOp: false,
        canAbortOp: false,
        canSkipOp: false,
        canToggleDiffMode: true,
        canOpenEditor: true,
        canCopyPath: true,
        fileNav: true,
        hunkNav: false,
      };
    case "conflict":
      return {
        canStage: true,
        canDiscard: false,
        canCommit: false,
        canMarkResolved: true,
        canContinueOp: true,
        canAbortOp: true,
        canSkipOp: source.op === "rebase",
        canToggleDiffMode: true,
        canOpenEditor: true,
        canCopyPath: true,
        fileNav: true,
        hunkNav: false,
      };
    case "commit":
    case "range":
      return {
        canStage: false,
        canDiscard: false,
        canCommit: false,
        canMarkResolved: false,
        canContinueOp: false,
        canAbortOp: false,
        canSkipOp: false,
        canToggleDiffMode: true,
        canOpenEditor: true,
        canCopyPath: true,
        fileNav: true,
        hunkNav: false,
      };
  }
}
