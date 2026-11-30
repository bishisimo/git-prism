export interface CommitFileStat {
  path: string;
  oldPath?: string;
  additions: number | null;
  deletions: number | null;
}

/** NUL-delimited numstat preserves Unicode, tabs, newlines and rename paths. */
export function extractCommitFileStats(raw: string): { text: string; files: CommitFileStat[] } {
  const start = raw.search(/^(?:\d+|-)\t(?:\d+|-)\t/m);
  if (start < 0) return { text: raw, files: [] };
  const records = raw.slice(start).split('\0');
  const files: CommitFileStat[] = [];
  let i = 0;
  while (i < records.length) {
    const match = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(records[i]);
    if (!match) break;
    i++;
    let path = match[3];
    let oldPath: string | undefined;
    if (!path) {
      oldPath = records[i++];
      path = records[i++];
    }
    if (path === undefined) break;
    files.push({ path, oldPath, additions: match[1] === '-' ? null : Number(match[1]), deletions: match[2] === '-' ? null : Number(match[2]) });
  }
  return { text: raw.slice(0, start) + records.slice(i).join('\0'), files };
}

export interface CommitFileNode {
  path: string;
  name: string;
  file?: CommitFileStat;
  children: CommitFileNode[];
}

export function buildCommitFileTree(files: CommitFileStat[]): CommitFileNode[] {
  const root: CommitFileNode[] = [];
  const directories = new Map<string, CommitFileNode>();
  for (const file of files) {
    const parts = file.path.split('/');
    let children = root;
    parts.forEach((name, index) => {
      const path = parts.slice(0, index + 1).join('/');
      if (index === parts.length - 1) {
        children.push({ path, name, file, children: [] });
      } else {
        let node = directories.get(path);
        if (!node) {
          node = { path, name, children: [] };
          directories.set(path, node);
          children.push(node);
        }
        children = node.children;
      }
    });
  }
  function sort(nodes: CommitFileNode[]) {
    nodes.sort((a, b) => Number(!!a.file) - Number(!!b.file) || a.name.localeCompare(b.name));
    nodes.forEach(node => sort(node.children));
  }
  sort(root);
  return root;
}
