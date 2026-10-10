/**
 * 推送失败的提示通道与决策模型。
 *
 * 通道约定：
 * - 顶栏 toast：成功、进行中、一行能说清且无需选择的失败
 * - 居中决策卡片：需要用户选下一步（非快进、lease 过期、保护分支、认证）
 * - 危险确认框：用户已主动勾选裸 force 时的二次确认
 * - 错误日志：真正失败（generic / 认证 / 保护分支）；可恢复决策不记
 *
 * 同一失败不得同时打 toast 再叠一层对话框。
 */

export type PushFailureKind =
  | "non-fast-forward"
  | "stale-lease"
  | "protected"
  | "auth"
  | "generic";

/** 可恢复的推送拒绝（转安全强制 / 拉取 / 变基）不进错误日志。 */
export function shouldRecordPushFailure(kind: PushFailureKind): boolean {
  return kind === "generic" || kind === "auth" || kind === "protected";
}

export type PushPromptTone = "warn" | "danger";

export type PushPromptActionId =
  | "force-with-lease"
  | "pull"
  | "fetch-retry"
  | "rebase-upstream"
  | "open-options";

export interface PushPromptAction {
  id: PushPromptActionId;
  label: string;
}

export interface PushPrompt {
  kind: PushFailureKind;
  tone: PushPromptTone;
  title: string;
  subtitle: string;
  explanation: string;
  rewriteLabel: string | null;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  raw: string;
  /** 主操作；认证/保护分支等仅告知时为 null，卡片只留关闭。 */
  primary: PushPromptAction | null;
  secondary: PushPromptAction | null;
}

export interface BuildPushPromptInput {
  raw: string;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  reflogActions: string[];
  allowForceWithLease: boolean;
}

const REWRITE_RULES: { re: RegExp; label: string }[] = [
  { re: /^\s*(rebase(\s|-)|pull --rebase)/i, label: "最近有变基" },
  { re: /^\s*commit \(amend\)/i, label: "最近有修正提交" },
  { re: /^\s*reset:/i, label: "最近有重置" },
];

/** 从最近若干条 reflog 动作判断本地是否刚改写过历史，并给出短标签。 */
export function detectHistoryRewrite(actions: string[]): string | null {
  for (const action of actions.slice(0, 8)) {
    for (const rule of REWRITE_RULES) {
      if (rule.re.test(action)) return rule.label;
    }
  }
  return null;
}

/** 将 git 长输出收成可进 toast 的一行（跳过 hint）。 */
export function shortErrorLine(raw: string, max = 160): string {
  const text = raw.trim();
  if (!text) return "操作失败";
  const line =
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !/^hint:/i.test(l)) ?? text;
  if (line.length <= max) return line;
  return `${line.slice(0, max)}…`;
}

export function classifyPushError(raw: string): PushFailureKind {
  const t = raw.toLowerCase();
  if (
    /protected branch|cannot force-push|gh006|pre-receive hook declined|branch is protected/.test(
      t,
    )
  ) {
    return "protected";
  }
  if (
    /permission denied|authentication failed|could not read from remote|access denied|403|401|publickey|could not resolve hostname/.test(
      t,
    )
  ) {
    return "auth";
  }
  if (/stale info|failed to push.*lease|is not equal to expected/.test(t)) {
    return "stale-lease";
  }
  if (/non-fast-forward/.test(t)) return "non-fast-forward";
  if (/\[rejected]|\[remote rejected]|failed to push some refs/.test(t)) {
    return "non-fast-forward";
  }
  return "generic";
}

function action(
  id: PushPromptActionId,
  label: string,
): PushPromptAction {
  return { id, label };
}

const OPTIONS = action("open-options", "打开推送选项");

function pickSecondary(
  primary: PushPromptAction | null,
  candidate: PushPromptAction | null,
): PushPromptAction | null {
  if (!candidate || candidate.id === primary?.id) return null;
  return candidate;
}

/** 变基刚完成时的短提示：有上游则点出随后推送可能需要 lease。 */
export function rebaseFinishedToast(hasUpstream: boolean): string {
  return hasUpstream
    ? "变基已完成。该分支若已推送过，下次请用安全强制推送。"
    : "变基已完成";
}

/**
 * 把一次推送失败收成决策卡片数据。
 * 无需用户选择的普通失败返回 null，由调用方用 toast 显示短句。
 */
export function buildPushPrompt(input: BuildPushPromptInput): PushPrompt | null {
  const kind = classifyPushError(input.raw);
  if (kind === "generic") return null;

  const rewriteLabel = detectHistoryRewrite(input.reflogActions);
  const diverged = input.ahead > 0 && input.behind > 0;
  const canLease = input.allowForceWithLease;
  const lease = canLease ? action("force-with-lease", "安全强制推送") : null;
  const pull = action("pull", "拉取后再推");
  const rebase = input.upstream ? action("rebase-upstream", "变基到上游") : null;
  const fetchRetry = action("fetch-retry", "获取后再试");

  const base = {
    kind,
    rewriteLabel,
    branch: input.branch,
    upstream: input.upstream,
    ahead: input.ahead,
    behind: input.behind,
    raw: input.raw.trim(),
  };

  if (kind === "auth") {
    return {
      ...base,
      tone: "danger",
      title: "无法连接到远程",
      subtitle: "认证或网络失败，推送没有发出去",
      explanation: "检查 SSH 密钥 / HTTPS 凭据，以及远程地址是否可访问。",
      primary: null,
      secondary: null,
    };
  }

  if (kind === "protected") {
    return {
      ...base,
      tone: "danger",
      title: "远程拒绝覆盖此分支",
      subtitle: "分支受保护，强制推送也不会被接受",
      explanation:
        "这类拒绝来自远程仓库策略，而不是本地历史。请改用合并请求，或请仓库管理员处理。",
      primary: null,
      secondary: OPTIONS,
    };
  }

  if (kind === "stale-lease") {
    const primary = fetchRetry;
    return {
      ...base,
      tone: "warn",
      title: "安全强制推送未生效",
      subtitle: "远程在你上次获取之后又有了新提交",
      explanation:
        "lease 会核对远程是否仍是你上次看到的提交。先获取，再决定是变基到上游，还是在确认无人抢先推送后再试。",
      primary,
      secondary: pickSecondary(primary, rebase ?? OPTIONS),
    };
  }

  if (rewriteLabel) {
    const primary = lease ?? OPTIONS;
    return {
      ...base,
      tone: "warn",
      title: "需要安全强制推送",
      subtitle: `${rewriteLabel}，普通推送会被远程拒绝`,
      explanation:
        "变基或修正提交会改写本地历史，远程仍指向旧提交。此时拉取会把旧提交叠回来。安全强制推送只在远程未被他人更新时覆盖。",
      primary,
      secondary: pickSecondary(primary, OPTIONS),
    };
  }

  if (input.behind > 0 && input.ahead === 0) {
    return {
      ...base,
      tone: "warn",
      title: "远程有尚未拉取的提交",
      subtitle: "当前分支可以先快进，再推送",
      explanation: "本地没有独有提交，拉取即可与远程对齐。对齐后再点推送。",
      primary: pull,
      secondary: OPTIONS,
    };
  }

  if (diverged) {
    const primary = rebase ?? lease ?? OPTIONS;
    const secondary = rebase ? lease ?? OPTIONS : OPTIONS;
    return {
      ...base,
      tone: "warn",
      title: "本地与远程已分叉",
      subtitle: "不能快进拉取，需要先选一条路",
      explanation:
        "两边都有对方没有的提交。若远程有你需要的提交，应变基到上游再推送；若你刚改写过历史，才应使用安全强制推送。",
      primary,
      secondary: pickSecondary(primary, secondary),
    };
  }

  const primary = lease ?? OPTIONS;
  return {
    ...base,
    tone: "warn",
    title: "推送被拒绝",
    subtitle: "远程不是当前提交的祖先（非快进）",
    explanation:
      "常见于变基、修正提交，或远程有新提交。若刚改写过历史，使用安全强制推送；否则先获取再决定。",
    primary,
    secondary: pickSecondary(primary, OPTIONS),
  };
}
