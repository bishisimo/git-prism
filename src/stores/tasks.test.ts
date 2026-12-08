import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskLogChunk, TaskRunInfo } from "../types";

const handlers = new Map<string, (e: { payload: unknown }) => void>();
const api = {
  listTasks: vi.fn(async () => [] as TaskRunInfo[]),
  runProjectCommand: vi.fn(),
  getTaskLog: vi.fn(),
  stopTask: vi.fn(),
};

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, fn: (e: { payload: unknown }) => void) => {
    handlers.set(name, fn);
    return () => handlers.delete(name);
  }),
}));
vi.mock("../api/tauri", () => ({ api }));

const emit = (name: string, payload: unknown) => handlers.get(name)!({ payload });

const run = (over: Partial<TaskRunInfo> = {}): TaskRunInfo => ({
  runId: "r1",
  projectPath: "/p",
  commandId: "c1",
  commandName: "cicd",
  command: "ascli build",
  cwd: "/p",
  status: "running",
  startedAt: 1,
  ...over,
});

describe("task store", () => {
  beforeEach(() => {
    vi.resetModules();
    handlers.clear();
  });

  it("final status event ends the run even if it beats the run() response", async () => {
    const tasks = await import("./tasks");
    await tasks.initTasks();
    let resolveRun!: (r: TaskRunInfo) => void;
    api.runProjectCommand.mockReturnValue(new Promise((r) => (resolveRun = r)));
    const pending = tasks.runCommand("k", "/p", "c1");
    emit("task-status", run());
    emit("task-status", run({ status: "success", exitCode: 0, finishedAt: 9 }));
    resolveRun(run());
    await pending;
    expect(tasks.latestRun("/p", "c1")?.status).toBe("success");
  });

  it("a stale log snapshot does not revert a finished run", async () => {
    const tasks = await import("./tasks");
    await tasks.initTasks();
    emit("task-status", run());
    let resolveLog!: (c: TaskLogChunk) => void;
    api.getTaskLog.mockReturnValue(new Promise((r) => (resolveLog = r)));
    const loading = tasks.loadTaskLog("r1");
    emit("task-status", run({ status: "success", exitCode: 0, finishedAt: 9 }));
    resolveLog({ run: run(), lines: [{ seq: 1, stream: "sys", text: "$ ascli" }], firstSeq: 1 });
    await loading;
    expect(tasks.latestRun("/p", "c1")?.status).toBe("success");
    expect(tasks.runningCount("/p")).toBe(0);
  });
});
