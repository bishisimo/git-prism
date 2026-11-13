import type { BranchInfo } from "../types";

/** 从远程分支建议本地分支名；本地同名时给出可直接使用的备份名。 */
export function suggestLocalBranchName(
  source: BranchInfo | undefined,
  branches: BranchInfo[],
): string {
  if (!source?.isRemote) return "";
  const slash = source.name.indexOf("/");
  const localName = slash >= 0 ? source.name.slice(slash + 1) : source.name;
  if (!localName) return "";
  return branches.some((b) => !b.isRemote && b.name === localName)
    ? `${localName}-backup`
    : localName;
}
