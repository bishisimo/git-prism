import { reactive } from "vue";
import { listen } from "@tauri-apps/api/event";
import { api } from "../api/tauri";
import { parseAnsiLine, type AnsiSegment, type AnsiState } from "../utils/ansi";
import type { TaskLogLine, TaskOutputEvent, TaskRunInfo } from "../types";

/** 前端最多保留的日志行数（与后端缓冲区上限一致）。 */
const MAX_LOG_LINES = 20_000;

/** 解析过颜色码的日志行：`plain` 用于复制，`segments` 用于渲染。 */
export interface RenderedLogLine extends TaskLogLine {
  plain: string;
  segments: AnsiSegment[];
}

interface TaskLog {
  lines: RenderedLogLine[];
  /** stdout / stderr 各自的颜色状态，可跨行延续。 */
  ansi: { out: AnsiState; err: AnsiState };
  /** 已收到的最大序号。 */
  lastSeq: number;
  /** 最近一次收到程序输出（非 sys 行）的本地时间。 */
  lastOutputAt?: number;
  /** 更早的日志已被丢弃。 */
  truncated: boolean;
}

/** `${projectPath}\u0000${commandId}` → 该命令最近一次运行。 */
export const taskRuns = reactive(new Map<string, TaskRunInfo>());
/** runId → 已加载的日志；只有打开过日志的运行才会建立。 */
export const taskLogs = reactive(new Map<string, TaskLog>());

export function taskKey(projectPath: string, commandId: string) {
  return `${projectPath}\u0000${commandId}`;
}

export function latestRun(projectPath: string, commandId: string) {
  return taskRuns.get(taskKey(projectPath, commandId));
}

export function runningCount(projectPath: string) {
  let n = 0;
  for (const run of taskRuns.values()) {
    if (run.projectPath === projectPath && run.status === "running") n += 1;
  }
  return n;
}

function upsertRun(run: TaskRunInfo) {
  const key = taskKey(run.projectPath, run.commandId);
  const prev = taskRuns.get(key);
  if (prev && prev.runId !== run.runId) {
    // 新一次运行取代旧记录；后端也只保留最近一次。
    if (prev.startedAt > run.startedAt) return;
    taskLogs.delete(prev.runId);
  } else if (prev && prev.status !== "running" && run.status === "running") {
    // 快速结束的命令：结束事件可能早于 run 调用的返回值到达，不能被旧快照覆盖。
    return;
  }
  taskRuns.set(key, run);
}

function appendLines(log: TaskLog, lines: TaskLogLine[]) {
  for (const line of lines) {
    if (line.seq <= log.lastSeq) continue;
    if (line.stream === "sys") {
      log.lines.push({ ...line, plain: line.text, segments: [{ text: line.text, style: "" }] });
    } else {
      const parsed = parseAnsiLine(line.text, log.ansi[line.stream]);
      log.ansi[line.stream] = parsed.state;
      log.lines.push({ ...line, plain: parsed.plain, segments: parsed.segments });
    }
    log.lastSeq = line.seq;
    if (line.stream !== "sys") log.lastOutputAt = Date.now();
  }
  if (log.lines.length > MAX_LOG_LINES) {
    log.lines.splice(0, log.lines.length - MAX_LOG_LINES);
    log.truncated = true;
  }
}

function newLog(): TaskLog {
  return { lines: [], ansi: { out: {}, err: {} }, lastSeq: 0, truncated: false };
}

const loading = new Map<string, Promise<void>>();

/** 拉取（或补齐）某次运行的日志；之后由 `task-output` 事件增量追加。 */
export function loadTaskLog(runId: string): Promise<void> {
  const inflight = loading.get(runId);
  if (inflight) return inflight;
  const job = (async () => {
    const existing = taskLogs.get(runId);
    const chunk = await api.getTaskLog(runId, existing?.lastSeq);
    upsertRun(chunk.run);
    const log = taskLogs.get(runId) ?? newLog();
    if (chunk.firstSeq > log.lastSeq + 1) {
      // 本地缺的部分已在后端被丢弃，只能从现有缓冲区重新开始。
      log.lines = [];
      log.ansi = { out: {}, err: {} };
      log.truncated = chunk.firstSeq > 1;
    }
    appendLines(log, chunk.lines);
    taskLogs.set(runId, log);
  })().finally(() => loading.delete(runId));
  loading.set(runId, job);
  return job;
}

let initPromise: Promise<void> | null = null;

/** 订阅任务事件并同步已有运行；可重复调用。 */
export function initTasks(): Promise<void> {
  initPromise ??= (async () => {
    await listen<TaskRunInfo>("task-status", (e) => upsertRun(e.payload));
    await listen<TaskOutputEvent>("task-output", (e) => {
      const { runId, lines } = e.payload;
      const log = taskLogs.get(runId);
      if (!log || lines.length === 0) return;
      if (lines[0].seq > log.lastSeq + 1) {
        void loadTaskLog(runId);
        return;
      }
      appendLines(log, lines);
    });
    for (const run of await api.listTasks()) upsertRun(run);
  })().catch((error) => {
    initPromise = null;
    console.warn("任务事件订阅失败", error);
  });
  return initPromise;
}

export async function runCommand(repoKey: string, projectPath: string, commandId: string) {
  const run = await api.runProjectCommand(repoKey, projectPath, commandId);
  upsertRun(run);
  return run;
}

export function stopRun(runId: string) {
  return api.stopTask(runId);
}
