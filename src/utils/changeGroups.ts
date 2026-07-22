import type { ChangeFile } from "../types";

export interface ChangeTreeNode {
  /** 目录前缀或文件完整路径 */
  key: string;
  name: string;
  file?: ChangeFile;
  /** 终端目录节点（无子文件时仍作为目录展示，如 ignored `config/`） */
  isDir?: boolean;
  children: ChangeTreeNode[];
}

/** 将变更文件建成可折叠的目录树（按路径段嵌套） */
export function buildChangeTree(files: ChangeFile[]): ChangeTreeNode[] {
  const root: ChangeTreeNode[] = [];

  for (const f of files) {
    const parts = f.path.replace(/\\/g, "/").split("/").filter(Boolean);
    if (parts.length === 0) continue;

    let nodes = root;
    let path = "";
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i]!;
      path = path ? `${path}/${part}` : part;
      const isLeaf = i === parts.length - 1;
      if (isLeaf) {
        if (f.isDir) {
          let folder = nodes.find((n) => n.key === path && !n.file);
          if (!folder) {
            folder = { key: path, name: part, isDir: true, children: [] };
            nodes.push(folder);
          } else {
            folder.isDir = true;
          }
        } else {
          nodes.push({ key: f.path, name: part, file: f, children: [] });
        }
      } else {
        let folder = nodes.find((n) => n.key === path && !n.file);
        if (!folder) {
          folder = { key: path, name: part, isDir: true, children: [] };
          nodes.push(folder);
        }
        nodes = folder.children;
      }
    }
  }

  const sortNodes = (nodes: ChangeTreeNode[]) => {
    nodes.sort((a, b) => {
      const af = a.file ? 1 : 0;
      const bf = b.file ? 1 : 0;
      if (af !== bf) return af - bf;
      return a.name.localeCompare(b.name);
    });
    nodes.forEach((n) => sortNodes(n.children));
  };
  sortNodes(root);
  return root;
}

export function collectFiles(node: ChangeTreeNode): ChangeFile[] {
  if (node.file) return [node.file];
  return node.children.flatMap(collectFiles);
}

export function countFiles(node: ChangeTreeNode): number {
  if (node.isDir && !node.file && node.children.length === 0) return 0;
  return collectFiles(node).length;
}
