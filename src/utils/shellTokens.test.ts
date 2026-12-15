import { describe, expect, it } from "vitest";
import { tokenizeShell } from "./shellTokens";

const kinds = (text: string) =>
  tokenizeShell(text)
    .filter((t) => t.kind !== "space")
    .map((t) => `${t.kind}:${t.text}`);

describe("tokenizeShell", () => {
  it("区分程序名、参数与选项", () => {
    expect(kinds("ascli build temporary --wait")).toEqual([
      "program:ascli",
      "arg:build",
      "arg:temporary",
      "flag:--wait",
    ]);
  });

  it("运算符之后重新识别程序名", () => {
    expect(kinds("npm ci && npm run build | tee out.log")).toEqual([
      "program:npm",
      "arg:ci",
      "op:&&",
      "program:npm",
      "arg:run",
      "arg:build",
      "op:|",
      "program:tee",
      "arg:out.log",
    ]);
  });

  it("识别环境变量、前缀与引号字符串", () => {
    expect(kinds(`RUST_LOG=debug sudo cargo run -- "a && b"`)).toEqual([
      "env:RUST_LOG=debug",
      "program:sudo",
      "program:cargo",
      "arg:run",
      "flag:--",
      'string:"a && b"',
    ]);
  });

  it("拼接后还原原文", () => {
    const src = "make  build \\\n  -j4 'x y'";
    expect(tokenizeShell(src).map((t) => t.text).join("")).toBe(src);
  });
});
