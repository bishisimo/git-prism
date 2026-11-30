import type { BranchInfo } from "../types";

export interface BranchNode {
  key: string;
  label: string;
  /** 分支全名，或文件夹对应的路径前缀。 */
  path: string;
  branch?: BranchInfo;
  children: BranchNode[];
}

/** 文件夹 key 与分支 ref 区分开。同名分支和子目录可以同时点开。 */
function folderKey(path: string) {
  return `folder:${path}`;
}

/**
 * 按 `/` 把分支收成目录。
 * `origin/release` 与 `origin/release/1.1` 会同时留下同名分支和同名目录，两者都可以点开。
 */
export function buildBranchTree(
  list: BranchInfo[],
  opts?: { pinCurrent?: boolean },
): BranchNode[] {
  const root: BranchNode[] = [];

  for (const b of list) {
    const parts = b.name.split("/").filter(Boolean);
    if (parts.length === 1) {
      root.push({ key: b.name, path: b.name, label: b.name, branch: b, children: [] });
      continue;
    }
    let nodes = root;
    let path = "";
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      path = path ? `${path}/${part}` : part;
      const isLeaf = i === parts.length - 1;
      if (isLeaf) {
        nodes.push({ key: b.name, path: b.name, label: part, branch: b, children: [] });
      } else {
        let folder = nodes.find((n) => !n.branch && n.path === path);
        if (!folder) {
          folder = { key: folderKey(path), path, label: part, children: [] };
          nodes.push(folder);
        }
        nodes = folder.children;
      }
    }
  }

  const sortNodes = (nodes: BranchNode[]) => {
    nodes.sort((a, b) => {
      const af = a.branch ? 1 : 0;
      const bf = b.branch ? 1 : 0;
      if (af !== bf) return af - bf;
      return a.label.localeCompare(b.label);
    });
    nodes.forEach((n) => sortNodes(n.children));
  };
  sortNodes(root);

  if (opts?.pinCurrent) {
    pinCurrentToTop(root);
  }
  return root;
}

/** 将当前分支从树中抽出并置于根节点列表顶部，标签使用完整分支名。 */
function pinCurrentToTop(root: BranchNode[]) {
  const found = extractCurrentLeaf(root);
  if (!found?.branch) return;
  found.label = found.branch.name;
  found.key = found.branch.name;
  root.unshift(found);
}

function extractCurrentLeaf(nodes: BranchNode[]): BranchNode | null {
  for (let i = 0; i < nodes.length; i += 1) {
    const n = nodes[i];
    if (n.branch?.isCurrent) {
      nodes.splice(i, 1);
      return n;
    }
    if (!n.branch && n.children.length) {
      const found = extractCurrentLeaf(n.children);
      if (found) {
        if (n.children.length === 0) {
          nodes.splice(i, 1);
        }
        return found;
      }
    }
  }
  return null;
}

export function branchTreeContainsCurrent(node: BranchNode): boolean {
  if (node.branch?.isCurrent) return true;
  return node.children.some(branchTreeContainsCurrent);
}

export function countBranchLeaves(node: BranchNode): number {
  if (node.branch) return 1;
  return node.children.reduce((sum, c) => sum + countBranchLeaves(c), 0);
}

/** 将分支列表展平为单层节点（收藏区等）。 */
export function flatBranchNodes(list: BranchInfo[]): BranchNode[] {
  return list.map((b) => ({
    key: `flat:${b.name}`,
    path: b.name,
    label: b.name,
    branch: b,
    children: [],
  }));
}
