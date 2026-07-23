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
        canEditOpMessage: false,
        canToggleDiffMode: true,
        canOpenEditor: true,
        canCopyPath: true,
        fileNav: true,
        hunkNav: true,
      };
    case "conflict":
      return {
        canStage: true,
        canDiscard: false,
        canCommit: false,
        canMarkResolved: source.stopReason !== "edit" && source.stopReason !== "message",
        canContinueOp: true,
        canAbortOp: true,
        canSkipOp: source.op === "rebase",
        canEditOpMessage: source.stopReason === "message",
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
        canEditOpMessage: false,
        canToggleDiffMode: true,
        canOpenEditor: true,
        canCopyPath: true,
        fileNav: true,
        hunkNav: true,
      };
  }
}
