import type { ChangeFile } from "../types";

export interface ChangeTreeNode {
  /** 目录前缀或文件完整路径 */
  key: string;
  name: string;
  file?: ChangeFile;
  /** 终端目录节点（无子文件时仍作为目录展示，如 ignored `config/`） */
  isDir?: boolean;
  children: ChangeTreeNode[];
  /** 子树内文件条数（建树时写入） */
  fileCount: number;
}

/** 目录树展开后的可见行（不含 section 标题） */
export type FlatChangeRow =
  | {
      kind: "dir";
      key: string;
      name: string;
      depth: number;
      collapsed: boolean;
      node: ChangeTreeNode;
    }
  | {
      kind: "file";
      key: string;
      name: string;
      depth: number;
      file: ChangeFile;
    };

/** 将变更文件建成可折叠的目录树（按路径段嵌套，O(n)） */
export function buildChangeTree(files: ChangeFile[]): ChangeTreeNode[] {
  const root: ChangeTreeNode[] = [];
  const folderByKey = new Map<string, ChangeTreeNode>();

  const ensureFolder = (
    parentChildren: ChangeTreeNode[],
    key: string,
    name: string,
  ): ChangeTreeNode => {
    let folder = folderByKey.get(key);
    if (!folder) {
      folder = { key, name, isDir: true, children: [], fileCount: 0 };
      folderByKey.set(key, folder);
      parentChildren.push(folder);
    } else {
      folder.isDir = true;
    }
    return folder;
  };

  for (const f of files) {
    const parts = f.path.replace(/\\/g, "/").split("/").filter(Boolean);
    if (parts.length === 0) continue;

    let children = root;
    let path = "";
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]!;
      path = path ? `${path}/${part}` : part;
      const isLeaf = i === parts.length - 1;
      if (isLeaf) {
        if (f.isDir) {
          ensureFolder(children, path, part);
        } else {
          children.push({
            key: f.path,
            name: part,
            file: f,
            children: [],
            fileCount: 1,
          });
        }
      } else {
        const folder = ensureFolder(children, path, part);
        children = folder.children;
      }
    }
  }

  const finalize = (nodes: ChangeTreeNode[]): number => {
    nodes.sort((a, b) => {
      const af = a.file ? 1 : 0;
      const bf = b.file ? 1 : 0;
      if (af !== bf) return af - bf;
      return a.name.localeCompare(b.name);
    });
    let total = 0;
    for (const n of nodes) {
      if (n.file) {
        n.fileCount = 1;
        total += 1;
      } else {
        n.fileCount = finalize(n.children);
        total += n.fileCount;
      }
    }
    return total;
  };

  finalize(root);
  return root;
}

/** 按折叠状态展平目录树为可见行 */
export function flattenChangeTree(
  nodes: ChangeTreeNode[],
  collapsed: Record<string, boolean>,
  depth = 0,
): FlatChangeRow[] {
  const out: FlatChangeRow[] = [];
  for (const node of nodes) {
    if (node.file) {
      out.push({
        kind: "file",
        key: `${node.file.staged ? "s" : "u"}:${node.key}`,
        name: node.name,
        depth,
        file: node.file,
      });
      continue;
    }
    const isCollapsed = !!collapsed[node.key];
    out.push({
      kind: "dir",
      key: `d:${node.key}`,
      name: node.name,
      depth,
      collapsed: isCollapsed,
      node,
    });
    if (!isCollapsed && node.children.length) {
      out.push(...flattenChangeTree(node.children, collapsed, depth + 1));
    }
  }
  return out;
}

export function collectFiles(node: ChangeTreeNode): ChangeFile[] {
  if (node.file) return [node.file];
  const out: ChangeFile[] = [];
  const stack = [...node.children];
  while (stack.length) {
    const n = stack.pop()!;
    if (n.file) out.push(n.file);
    else if (n.children.length) stack.push(...n.children);
  }
  return out;
}

export function countFiles(node: ChangeTreeNode): number {
  if (typeof node.fileCount === "number") return node.fileCount;
  if (node.isDir && !node.file && node.children.length === 0) return 0;
  return collectFiles(node).length;
}
