import { describe, expect, it } from "vitest";
import {
  buildPushPrompt,
  classifyPushError,
  detectHistoryRewrite,
  rebaseFinishedToast,
  shortErrorLine,
  shouldRecordPushFailure,
  type BuildPushPromptInput,
} from "./pushFailure";

const NFF = `! [rejected]        feature -> feature (non-fast-forward)
error: failed to push some refs to 'github.com:org/repo.git'
hint: Updates were rejected because the remote contains work that you do
hint: not have locally.`;

const LEASE = `! [rejected]        feature -> feature (stale info)
error: failed to push some refs to 'origin'`;

const PROTECTED = `remote: error: GH006: Protected branch update failed for refs/heads/main.
remote: error: Cannot force-push to this branch
 ! [remote rejected] main -> main (protected branch hook declined)
error: failed to push some refs to 'github.com:org/repo.git'`;

const AUTH = `git@github.com: Permission denied (publickey).
fatal: Could not read from remote repository.`;

function input(partial: Partial<BuildPushPromptInput> & { raw: string }): BuildPushPromptInput {
  return {
    branch: "feature",
    upstream: "origin/feature",
    ahead: 3,
    behind: 3,
    reflogActions: [],
    allowForceWithLease: true,
    ...partial,
  };
}

describe("classifyPushError", () => {
  it("classifies non-fast-forward before generic rejected", () => {
    expect(classifyPushError(NFF)).toBe("non-fast-forward");
  });

  it("classifies protected even when the log also says rejected", () => {
    expect(classifyPushError(PROTECTED)).toBe("protected");
  });

  it("classifies stale lease", () => {
    expect(classifyPushError(LEASE)).toBe("stale-lease");
  });

  it("classifies auth", () => {
    expect(classifyPushError(AUTH)).toBe("auth");
  });

  it("returns generic for short local errors", () => {
    expect(classifyPushError("远程操作超时（120 秒），已中止：git push")).toBe("generic");
  });
});

describe("detectHistoryRewrite", () => {
  it("reads rebase finish from recent reflog", () => {
    expect(
      detectHistoryRewrite([
        "rebase (finish): returning to refs/heads/feature",
        "commit: wip",
      ]),
    ).toBe("最近有变基");
  });

  it("reads amend", () => {
    expect(detectHistoryRewrite(["commit (amend): fix typo"])).toBe("最近有修正提交");
  });

  it("ignores rewrite buried past the recent window", () => {
    const actions = Array.from({ length: 10 }, (_, i) =>
      i === 9 ? "rebase (finish): returning to refs/heads/feature" : "commit: x",
    );
    expect(detectHistoryRewrite(actions)).toBeNull();
  });
});

describe("shortErrorLine", () => {
  it("skips hint lines and returns the rejected line", () => {
    expect(shortErrorLine(NFF)).toMatch(/rejected/);
    expect(shortErrorLine(NFF)).not.toMatch(/^hint:/i);
  });
});

describe("buildPushPrompt", () => {
  it("returns null for generic errors so the caller can toast", () => {
    expect(buildPushPrompt(input({ raw: "远程操作超时（120 秒）" }))).toBeNull();
  });

  it("recommends force-with-lease after a rebase rewrite", () => {
    const prompt = buildPushPrompt(
      input({
        raw: NFF,
        reflogActions: ["rebase (finish): returning to refs/heads/feature"],
      }),
    );
    expect(prompt?.title).toBe("需要安全强制推送");
    expect(prompt?.primary?.id).toBe("force-with-lease");
    expect(prompt?.secondary?.id).toBe("open-options");
    expect(prompt?.rewriteLabel).toBe("最近有变基");
  });

  it("does not offer pull as the main action after rewrite", () => {
    const prompt = buildPushPrompt(
      input({
        raw: NFF,
        reflogActions: ["rebase (finish): returning to refs/heads/feature"],
        behind: 3,
        ahead: 3,
      }),
    );
    expect(prompt?.primary?.id).not.toBe("pull");
    expect(prompt?.secondary?.id).not.toBe("pull");
  });

  it("offers fast-forward pull when only behind", () => {
    const prompt = buildPushPrompt(
      input({
        raw: NFF,
        ahead: 0,
        behind: 2,
      }),
    );
    expect(prompt?.primary?.id).toBe("pull");
  });

  it("offers rebase onto upstream when diverged without rewrite", () => {
    const prompt = buildPushPrompt(
      input({
        raw: NFF,
        ahead: 2,
        behind: 1,
      }),
    );
    expect(prompt?.title).toBe("本地与远程已分叉");
    expect(prompt?.primary?.id).toBe("rebase-upstream");
    expect(prompt?.secondary?.id).toBe("force-with-lease");
  });

  it("asks to fetch again when lease is stale", () => {
    const prompt = buildPushPrompt(input({ raw: LEASE }));
    expect(prompt?.primary?.id).toBe("fetch-retry");
  });

  it("does not offer force on a protected branch", () => {
    const prompt = buildPushPrompt(input({ raw: PROTECTED }));
    expect(prompt?.primary).toBeNull();
    expect(prompt?.tone).toBe("danger");
  });
});

describe("rebaseFinishedToast", () => {
  it("mentions safe force-push when the branch already tracks a remote", () => {
    expect(rebaseFinishedToast(true)).toMatch(/安全强制推送/);
    expect(rebaseFinishedToast(false)).toBe("变基已完成");
  });
});

describe("shouldRecordPushFailure", () => {
  it("records terminal failures and generic errors", () => {
    expect(shouldRecordPushFailure("generic")).toBe(true);
    expect(shouldRecordPushFailure("auth")).toBe(true);
    expect(shouldRecordPushFailure("protected")).toBe(true);
  });

  it("does not record recoverable push decisions", () => {
    expect(shouldRecordPushFailure("non-fast-forward")).toBe(false);
    expect(shouldRecordPushFailure("stale-lease")).toBe(false);
  });
});
