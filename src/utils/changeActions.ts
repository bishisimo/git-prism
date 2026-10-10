export type ChangeActionScope = "file" | "dir" | "section";

export function discardChangesCopy(
  scope: ChangeActionScope,
  label: string,
  count: number,
): { title: string; content: string; positiveText: string } {
  const n = Math.max(1, count);
  if (scope === "section") {
    return {
      title: "丢弃全部未暂存更改",
      content: `将还原「${label}」分组中 ${n} 个已跟踪文件的工作区修改。不会影响已暂存内容，也不会删除未跟踪文件。此操作不可撤销。`,
      positiveText: "全部丢弃",
    };
  }
  if (scope === "dir") {
    return {
      title: "丢弃目录下的未暂存更改",
      content: `将还原「${label}」下 ${n} 个已跟踪文件的未暂存本地修改。不会删除该目录，也不会影响已暂存内容和未跟踪文件。此操作不可撤销。`,
      positiveText: "丢弃",
    };
  }
  return {
    title: "丢弃更改",
    content: `确定丢弃 ${label} 的未暂存本地修改？已跟踪文件会还原到 HEAD，此操作不可撤销。`,
    positiveText: "丢弃",
  };
}

export function deleteUntrackedCopy(
  scope: ChangeActionScope,
  label: string,
  count: number,
): { title: string; content: string; positiveText: string } {
  const n = Math.max(1, count);
  if (scope === "section") {
    return {
      title: "删除全部未跟踪文件",
      content: `将删除「未跟踪」中列出的 ${n} 个文件。只移除 Git 尚未跟踪的新增内容，不会删除已跟踪文件，也不会整目录清空已有工程文件。若某目录因此变空且本身未被跟踪，会一并去掉空目录。此操作不可撤销。`,
      positiveText: "全部删除",
    };
  }
  if (scope === "dir") {
    return {
      title: "删除未跟踪文件",
      content: `「${label}」下当前列出 ${n} 个未跟踪文件。将只删除这些新增文件，不会删除该目录里已跟踪的文件，也不会把整个已有目录从磁盘移除。若该目录因此变空且本身未被 Git 跟踪（整棵都是新建），会一并去掉空目录。此操作不可撤销。`,
      positiveText: "删除未跟踪",
    };
  }
  return {
    title: "删除未跟踪文件",
    content: `确定删除未跟踪文件 ${label}？只删除这一项新增内容，不会影响同目录下已跟踪的文件。此操作不可撤销。`,
    positiveText: "删除",
  };
}
