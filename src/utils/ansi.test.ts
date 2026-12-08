import { describe, expect, it } from "vitest";
import { parseAnsiLine } from "./ansi";

const E = "\u001b[";

describe("parseAnsiLine", () => {
  it("returns plain text untouched", () => {
    expect(parseAnsiLine("hello")).toEqual({ plain: "hello", segments: [{ text: "hello", style: "" }], state: {} });
  });

  it("splits basic colors and resets", () => {
    const r = parseAnsiLine(`${E}31merror${E}0m done`);
    expect(r.plain).toBe("error done");
    expect(r.segments).toEqual([
      { text: "error", style: "color:var(--ansi-1)" },
      { text: " done", style: "" },
    ]);
    expect(r.state).toEqual({});
  });

  it("uses bright color for bold basic colors", () => {
    expect(parseAnsiLine(`${E}1;32mok`).segments[0].style).toBe("color:var(--ansi-10);font-weight:700");
  });

  it("handles 256-color and truecolor, including colon form", () => {
    expect(parseAnsiLine(`${E}38;5;196mx`).segments[0].style).toBe("color:#ff0000");
    expect(parseAnsiLine(`${E}38;2;1;2;3mx`).segments[0].style).toBe("color:#010203");
    expect(parseAnsiLine(`${E}48:5:232mx`).segments[0].style).toBe("background-color:#080808");
  });

  it("carries state across lines", () => {
    const first = parseAnsiLine(`${E}33mwarn start`);
    const second = parseAnsiLine("still yellow", first.state);
    expect(second.segments[0].style).toBe("color:var(--ansi-3)");
    expect(parseAnsiLine(`${E}39mback`, second.state).segments[0].style).toBe("");
  });

  it("drops a truncated trailing sequence", () => {
    expect(parseAnsiLine(`text${E}38;5`).plain).toBe("text");
  });

  it("inverse swaps colors", () => {
    expect(parseAnsiLine(`${E}7;34mx`).segments[0].style).toBe("color:var(--bg-editor);background-color:var(--ansi-4)");
  });
});
