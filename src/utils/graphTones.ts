/**
 * 提交图色槽：色相错开，供 lane / 对比分支共用。
 * 0 = 品牌主线 teal；对比从 1 起（首对比为橙，与主线冷暖互补）。
 * 顺序：teal · 橙 · 紫 · 玫红 · 蓝 · 珊瑚 · 靛 · 青柠 · 品红 · 天空
 */
export const GRAPH_TONE_COUNT = 10;

export type GraphToneId =
  | "tone-0"
  | "tone-1"
  | "tone-2"
  | "tone-3"
  | "tone-4"
  | "tone-5"
  | "tone-6"
  | "tone-7"
  | "tone-8"
  | "tone-9"
  | "tone-shared"
  | "tone-base";

export const GRAPH_LANE_TONES: GraphToneId[] = [
  "tone-0",
  "tone-1",
  "tone-2",
  "tone-3",
  "tone-4",
  "tone-5",
  "tone-6",
  "tone-7",
  "tone-8",
  "tone-9",
];

/** lane 下标 → 色槽（循环）。 */
export function laneToneId(lane: number): GraphToneId {
  const i = ((lane % GRAPH_TONE_COUNT) + GRAPH_TONE_COUNT) % GRAPH_TONE_COUNT;
  return GRAPH_LANE_TONES[i]!;
}

/** 对比列表第 n 个分支（0-based）→ 色槽；与 lane n+1 对齐，避开主线 tone-0。 */
export function compareSlotToneId(slot: number): GraphToneId {
  const i = ((slot % (GRAPH_TONE_COUNT - 1)) + (GRAPH_TONE_COUNT - 1)) % (GRAPH_TONE_COUNT - 1);
  return GRAPH_LANE_TONES[i + 1]!;
}

/** 供 SVG / 侧条设置 `style="--g: var(--graph-N)"`。 */
export function toneCssVar(tone: GraphToneId): string {
  const key = tone.replace(/^tone-/, "");
  return `var(--graph-${key})`;
}

export function toneSoftCssVar(tone: GraphToneId): string {
  const key = tone.replace(/^tone-/, "");
  return `var(--graph-${key}-soft)`;
}
