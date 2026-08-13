import { gutter, GutterMarker } from "@codemirror/view";
import type { EditorView, BlockInfo } from "@codemirror/view";
import type { Extension } from "@codemirror/state";
import type { BlameCommitInfo, BlamePayload, BlameRange } from "../types";

const BLAME_HUES = [200, 165, 25, 145, 350, 190, 55, 175, 15, 210, 130, 40];

export function colorForCommit(commit: string): string {
  if (!commit || /^0+$/.test(commit)) return "var(--text-faint)";
  let h = 2166136261;
  for (let i = 0; i < commit.length; i++) {
    h ^= commit.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const u = h >>> 0;
  const hue = BLAME_HUES[u % BLAME_HUES.length]!;
  const sat = 40 + (u % 16);
  const light = 46 + ((u >>> 8) % 10);
  return `hsl(${hue} ${sat}% ${light}%)`;
}

export function findBlameRange(
  ranges: BlameRange[],
  lineNo: number,
): BlameRange | undefined {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = ranges[mid]!;
    if (lineNo < r.start) hi = mid - 1;
    else if (lineNo > r.end) lo = mid + 1;
    else return r;
  }
  return undefined;
}

function shortAuthor(author: string): string {
  const raw = author.trim();
  if (!raw) return "";
  const base = raw.includes("@") ? raw.split("@")[0]! : raw;
  const first = base.split(/[\s._-]+/).filter(Boolean)[0] ?? base;
  return first.length > 10 ? `${first.slice(0, 9)}…` : first;
}

export function blameLabel(info: BlameCommitInfo | undefined): string {
  if (!info) return "";
  return [info.time, shortAuthor(info.author)].filter(Boolean).join(" ");
}

class BlameMarker extends GutterMarker {
  constructor(
    readonly color: string,
    readonly label: string,
  ) {
    super();
  }

  eq(other: GutterMarker) {
    return (
      other instanceof BlameMarker &&
      other.color === this.color &&
      other.label === this.label
    );
  }

  toDOM() {
    const el = document.createElement("span");
    el.className = "cm-blame-mark";
    el.style.borderLeftColor = this.color;
    el.textContent = this.label;
    return el;
  }
}

const spacer = new BlameMarker("transparent", "00:00 MMMMMM");

/** Blame 行槽：首行显示作者/时间，其余行只留色条。 */
export function blameGutter(
  payload: BlamePayload,
  onHover: (lineNo: number, event: MouseEvent) => void,
  onLeave: () => void,
): Extension {
  const colors = new Map<string, string>();
  for (const commit of Object.keys(payload.commits)) {
    colors.set(commit, colorForCommit(commit));
  }
  for (const r of payload.ranges) {
    if (!colors.has(r.commit)) colors.set(r.commit, colorForCommit(r.commit));
  }

  return gutter({
    class: "cm-blame-gutter",
    renderEmptyElements: true,
    initialSpacer: () => spacer,
    lineMarker(_view: EditorView, line: BlockInfo) {
      const lineNo = _view.state.doc.lineAt(line.from).number;
      const range = findBlameRange(payload.ranges, lineNo);
      if (!range) return null;
      const color = colors.get(range.commit) ?? colorForCommit(range.commit);
      const label =
        range.start === lineNo
          ? blameLabel(payload.commits[range.commit])
          : "";
      return new BlameMarker(color, label);
    },
    domEventHandlers: {
      mouseover(view, line, event) {
        const lineNo = view.state.doc.lineAt(line.from).number;
        onHover(lineNo, event as MouseEvent);
        return false;
      },
      mouseout() {
        onLeave();
        return false;
      },
    },
  });
}
