/** 命令行展示用的轻量分词：只为着色，不做真正的 shell 解析。 */
export type ShellTokenKind = "program" | "env" | "flag" | "string" | "arg" | "op" | "space";

export interface ShellToken {
  kind: ShellTokenKind;
  text: string;
}

const OPERATORS = ["&&", "||", "|", ";", ">>", ">", "<", "&"];
// 这些运算符之后开始一个新命令，下一个词重新视为程序名。
const COMMAND_BREAKS = new Set(["&&", "||", "|", ";", "&"]);
const ENV_ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
// sudo 等前缀之后的词仍是真正要执行的程序。
const PREFIXES = new Set(["sudo", "env", "time", "nohup", "exec"]);

export function tokenizeShell(text: string): ShellToken[] {
  const tokens: ShellToken[] = [];
  let i = 0;
  let expectProgram = true;

  while (i < text.length) {
    const ch = text[i];

    if (/\s/.test(ch)) {
      let j = i;
      while (j < text.length && /\s/.test(text[j])) j++;
      const ws = text.slice(i, j);
      tokens.push({ kind: "space", text: ws });
      i = j;
      continue;
    }

    if (ch === "\\" && text[i + 1] === "\n") {
      tokens.push({ kind: "op", text: "\\" });
      i += 1;
      continue;
    }

    const op = OPERATORS.find((o) => text.startsWith(o, i));
    if (op) {
      tokens.push({ kind: "op", text: op });
      if (COMMAND_BREAKS.has(op)) expectProgram = true;
      i += op.length;
      continue;
    }

    // 读取一个词，引号内的空白和运算符不切分。
    let j = i;
    let quoted = false;
    while (j < text.length && !/\s/.test(text[j])) {
      const c = text[j];
      if (c === '"' || c === "'") {
        quoted = true;
        const end = text.indexOf(c, j + 1);
        j = end === -1 ? text.length : end + 1;
        continue;
      }
      if (c === "\\") {
        j += 2;
        continue;
      }
      if (OPERATORS.some((o) => text.startsWith(o, j))) break;
      j++;
    }
    const word = text.slice(i, j);
    i = j;

    let kind: ShellTokenKind;
    if (expectProgram && ENV_ASSIGN.test(word)) {
      kind = "env";
    } else if (expectProgram) {
      kind = "program";
      if (!PREFIXES.has(word)) expectProgram = false;
    } else if (/^--?[^-\s]/.test(word) || word === "--") {
      kind = "flag";
    } else if (quoted && /^["']/.test(word)) {
      kind = "string";
    } else {
      kind = "arg";
    }
    tokens.push({ kind, text: word });
  }

  return tokens;
}
