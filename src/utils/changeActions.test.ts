import { describe, expect, it } from "vitest";
import { deleteUntrackedCopy, discardChangesCopy } from "./changeActions";

describe("discardChangesCopy", () => {
  it("section copy mentions all unstaged and excludes untracked", () => {
    const c = discardChangesCopy("section", "未暂存", 10);
    expect(c.title).toBe("丢弃全部未暂存更改");
    expect(c.content).toContain("10 个");
    expect(c.content).toContain("不会删除未跟踪文件");
  });

  it("dir copy does not say the directory itself is deleted", () => {
    const c = discardChangesCopy("dir", "src", 3);
    expect(c.content).toContain("src");
    expect(c.content).toContain("不会删除该目录");
  });
});

describe("deleteUntrackedCopy", () => {
  it("dir copy clarifies mixed directories keep tracked files", () => {
    const c = deleteUntrackedCopy("dir", "src", 1);
    expect(c.title).toBe("删除未跟踪文件");
    expect(c.content).toContain("只删除这些新增文件");
    expect(c.content).toContain("不会删除该目录里已跟踪的文件");
    expect(c.content).not.toContain("删除文件夹");
  });

  it("section copy does not imply wiping existing directories", () => {
    const c = deleteUntrackedCopy("section", "未跟踪", 4);
    expect(c.content).toContain("不会删除已跟踪文件");
    expect(c.content).toContain("整目录清空");
  });
});
