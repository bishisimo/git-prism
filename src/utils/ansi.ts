/**
 * 解析 SGR（`ESC [ … m`）颜色/样式序列，把一行输出拆成带样式的片段。
 * 样式状态可跨行延续，调用方按流（stdout / stderr）各自保存状态。
 */

/** 颜色：0–255 为调色板索引，字符串为 `#rrggbb`。 */
export type AnsiColor = number | string;

export interface AnsiState {
  fg?: AnsiColor;
  bg?: AnsiColor;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
  strike?: boolean;
}

export interface AnsiSegment {
  text: string;
  /** 内联 CSS；无样式时为空串。 */
  style: string;
}

export interface ParsedAnsiLine {
  plain: string;
  segments: AnsiSegment[];
  state: AnsiState;
}

// eslint-disable-next-line no-control-regex
const SGR = /\u001b\[([0-9;:]*)m/g;

const CUBE = [0, 95, 135, 175, 215, 255];

function hex(n: number) {
  return n.toString(16).padStart(2, "0");
}

/** 16 色走主题变量；216 色立方与灰阶按 xterm 规则换算。 */
function cssColor(c: AnsiColor): string {
  if (typeof c === "string") return c;
  if (c < 16) return `var(--ansi-${c})`;
  if (c < 232) {
    const i = c - 16;
    const r = CUBE[Math.floor(i / 36)];
    const g = CUBE[Math.floor(i / 6) % 6];
    const b = CUBE[i % 6];
    return `#${hex(r)}${hex(g)}${hex(b)}`;
  }
  const v = 8 + (c - 232) * 10;
  return `#${hex(v)}${hex(v)}${hex(v)}`;
}

function clamp(n: number) {
  return Math.max(0, Math.min(255, Number.isFinite(n) ? n : 0));
}

/** 解析 38/48 的扩展颜色参数，返回颜色与消耗的参数个数。 */
function extendedColor(params: number[], i: number): [AnsiColor | undefined, number] {
  const mode = params[i + 1];
  if (mode === 5 && params.length > i + 2) return [clamp(params[i + 2]), 2];
  if (mode === 2 && params.length > i + 4) {
    const [r, g, b] = [params[i + 2], params[i + 3], params[i + 4]].map(clamp);
    return [`#${hex(r)}${hex(g)}${hex(b)}`, 4];
  }
  return [undefined, params.length - i - 1];
}

function applySgr(state: AnsiState, raw: string): AnsiState {
  // 冒号子参数（38:2::r:g:b）与分号同等看待；空参数视为 0。
  const params = raw === "" ? [0] : raw.split(/[;:]/).map((p) => (p === "" ? 0 : Number(p)));
  const next: AnsiState = { ...state };
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    if (p === 0) {
      for (const k of Object.keys(next) as (keyof AnsiState)[]) delete next[k];
    } else if (p === 1) next.bold = true;
    else if (p === 2) next.dim = true;
    else if (p === 3) next.italic = true;
    else if (p === 4) next.underline = true;
    else if (p === 7) next.inverse = true;
    else if (p === 9) next.strike = true;
    else if (p === 21 || p === 22) {
      delete next.bold;
      delete next.dim;
    } else if (p === 23) delete next.italic;
    else if (p === 24) delete next.underline;
    else if (p === 27) delete next.inverse;
    else if (p === 29) delete next.strike;
    else if (p >= 30 && p <= 37) next.fg = p - 30;
    else if (p === 39) delete next.fg;
    else if (p >= 40 && p <= 47) next.bg = p - 40;
    else if (p === 49) delete next.bg;
    else if (p >= 90 && p <= 97) next.fg = p - 90 + 8;
    else if (p >= 100 && p <= 107) next.bg = p - 100 + 8;
    else if (p === 38 || p === 48) {
      const [color, used] = extendedColor(params, i);
      if (color !== undefined) {
        if (p === 38) next.fg = color;
        else next.bg = color;
      }
      i += used;
    }
  }
  return next;
}

export function styleOf(state: AnsiState): string {
  let fg = state.fg;
  // 粗体 + 基础 8 色时用对应亮色，和多数终端一致。
  if (state.bold && typeof fg === "number" && fg < 8) fg += 8;
  let color = fg !== undefined ? cssColor(fg) : "";
  let background = state.bg !== undefined ? cssColor(state.bg) : "";
  if (state.inverse) {
    [color, background] = [background || "var(--bg-editor)", color || "var(--text)"];
  }
  const parts: string[] = [];
  if (color) parts.push(`color:${color}`);
  if (background) parts.push(`background-color:${background}`);
  if (state.bold) parts.push("font-weight:700");
  if (state.dim) parts.push("opacity:0.65");
  if (state.italic) parts.push("font-style:italic");
  const deco = [state.underline && "underline", state.strike && "line-through"].filter(Boolean);
  if (deco.length) parts.push(`text-decoration:${deco.join(" ")}`);
  return parts.join(";");
}

export function parseAnsiLine(text: string, state: AnsiState = {}): ParsedAnsiLine {
  if (!text.includes("\u001b")) {
    return { plain: text, segments: [{ text, style: styleOf(state) }], state };
  }
  const segments: AnsiSegment[] = [];
  let plain = "";
  let current = state;
  let last = 0;
  const push = (chunk: string) => {
    if (!chunk) return;
    plain += chunk;
    const style = styleOf(current);
    const prev = segments[segments.length - 1];
    if (prev && prev.style === style) prev.text += chunk;
    else segments.push({ text: chunk, style });
  };
  for (const m of text.matchAll(SGR)) {
    push(text.slice(last, m.index));
    current = applySgr(current, m[1]);
    last = m.index + m[0].length;
  }
  // 截断等原因留下的残缺序列不显示。
  // eslint-disable-next-line no-control-regex
  push(text.slice(last).replace(/\u001b\[?[0-9;:]*$/, ""));
  return { plain, segments, state: current };
}
