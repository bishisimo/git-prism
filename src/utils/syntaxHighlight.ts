import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cmake from "highlight.js/lib/languages/cmake";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import dart from "highlight.js/lib/languages/dart";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import graphql from "highlight.js/lib/languages/graphql";
import haskell from "highlight.js/lib/languages/haskell";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import less from "highlight.js/lib/languages/less";
import lua from "highlight.js/lib/languages/lua";
import makefile from "highlight.js/lib/languages/makefile";
import markdown from "highlight.js/lib/languages/markdown";
import nginx from "highlight.js/lib/languages/nginx";
import objectivec from "highlight.js/lib/languages/objectivec";
import perl from "highlight.js/lib/languages/perl";
import php from "highlight.js/lib/languages/php";
import plaintext from "highlight.js/lib/languages/plaintext";
import powershell from "highlight.js/lib/languages/powershell";
import python from "highlight.js/lib/languages/python";
import r from "highlight.js/lib/languages/r";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import scala from "highlight.js/lib/languages/scala";
import scss from "highlight.js/lib/languages/scss";
import shell from "highlight.js/lib/languages/shell";
import sql from "highlight.js/lib/languages/sql";
import swift from "highlight.js/lib/languages/swift";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

/** Skip highlighting for oversized payloads to keep the UI responsive. */
const MAX_HIGHLIGHT_CHARS = 400_000;
const MAX_HIGHLIGHT_LINES = 20_000;

hljs.registerLanguage("bash", bash);
hljs.registerLanguage("c", c);
hljs.registerLanguage("cmake", cmake);
hljs.registerLanguage("cpp", cpp);
hljs.registerLanguage("csharp", csharp);
hljs.registerLanguage("css", css);
hljs.registerLanguage("dart", dart);
hljs.registerLanguage("diff", diff);
hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("go", go);
hljs.registerLanguage("graphql", graphql);
hljs.registerLanguage("haskell", haskell);
hljs.registerLanguage("ini", ini);
hljs.registerLanguage("java", java);
hljs.registerLanguage("javascript", javascript);
hljs.registerLanguage("json", json);
hljs.registerLanguage("kotlin", kotlin);
hljs.registerLanguage("less", less);
hljs.registerLanguage("lua", lua);
hljs.registerLanguage("makefile", makefile);
hljs.registerLanguage("markdown", markdown);
hljs.registerLanguage("nginx", nginx);
hljs.registerLanguage("objectivec", objectivec);
hljs.registerLanguage("perl", perl);
hljs.registerLanguage("php", php);
hljs.registerLanguage("plaintext", plaintext);
hljs.registerLanguage("powershell", powershell);
hljs.registerLanguage("python", python);
hljs.registerLanguage("r", r);
hljs.registerLanguage("ruby", ruby);
hljs.registerLanguage("rust", rust);
hljs.registerLanguage("scala", scala);
hljs.registerLanguage("scss", scss);
hljs.registerLanguage("shell", shell);
hljs.registerLanguage("sql", sql);
hljs.registerLanguage("swift", swift);
hljs.registerLanguage("typescript", typescript);
hljs.registerLanguage("xml", xml);
hljs.registerLanguage("yaml", yaml);

const EXT_LANG: Record<string, string> = {
  bash: "bash",
  c: "c",
  cc: "cpp",
  cmake: "cmake",
  conf: "ini",
  cpp: "cpp",
  cs: "csharp",
  css: "css",
  cxx: "cpp",
  dart: "dart",
  diff: "diff",
  dockerfile: "dockerfile",
  env: "bash",
  go: "go",
  graphql: "graphql",
  gql: "graphql",
  h: "c",
  hh: "cpp",
  hpp: "cpp",
  htm: "xml",
  html: "xml",
  hs: "haskell",
  ini: "ini",
  java: "java",
  js: "javascript",
  jsx: "javascript",
  json: "json",
  jsonc: "json",
  kt: "kotlin",
  kts: "kotlin",
  less: "less",
  lua: "lua",
  m: "objectivec",
  md: "markdown",
  mdx: "markdown",
  mk: "makefile",
  mm: "objectivec",
  nginx: "nginx",
  patch: "diff",
  php: "php",
  pl: "perl",
  pm: "perl",
  ps1: "powershell",
  psm1: "powershell",
  py: "python",
  pyi: "python",
  r: "r",
  rb: "ruby",
  rs: "rust",
  sass: "scss",
  scala: "scala",
  scss: "scss",
  sh: "bash",
  sql: "sql",
  svg: "xml",
  swift: "swift",
  toml: "ini",
  ts: "typescript",
  tsx: "typescript",
  txt: "plaintext",
  vue: "xml",
  xml: "xml",
  yaml: "yaml",
  yml: "yaml",
  zsh: "bash",
};

const BASENAME_LANG: Record<string, string> = {
  dockerfile: "dockerfile",
  makefile: "makefile",
  gnumakefile: "makefile",
  cmakelists: "cmake",
  ".gitignore": "ini",
  ".gitattributes": "ini",
  ".editorconfig": "ini",
  ".env": "bash",
  ".npmrc": "ini",
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Resolve highlight.js language id from a file path (extension / basename). */
export function languageFromPath(path: string | null | undefined): string | null {
  if (!path) return null;
  const base = path.split(/[/\\]/).pop() ?? path;
  const lower = base.toLowerCase();
  if (BASENAME_LANG[lower]) return BASENAME_LANG[lower]!;
  if (lower.startsWith(".") && BASENAME_LANG[lower]) return BASENAME_LANG[lower]!;
  const stem = lower.includes(".") ? lower.slice(0, lower.lastIndexOf(".")) : lower;
  if (BASENAME_LANG[stem]) return BASENAME_LANG[stem]!;
  const dot = lower.lastIndexOf(".");
  if (dot < 0) return null;
  return EXT_LANG[lower.slice(dot + 1)] ?? null;
}

/**
 * Split highlight.js HTML into self-contained lines so virtualized rows can use v-html.
 * Open spans spanning newlines are closed at line end and reopened on the next line.
 */
function splitHighlightedHtml(html: string): string[] {
  const rawLines = html.split("\n");
  const out: string[] = [];
  const open: string[] = [];

  for (const line of rawLines) {
    let rendered = open.join("") + line;
    if (open.length) rendered += "</span>".repeat(open.length);
    out.push(rendered);

    const tagRe = /<\/?span\b[^>]*>/gi;
    let m: RegExpExecArray | null;
    while ((m = tagRe.exec(line)) !== null) {
      const tag = m[0];
      if (tag.startsWith("</")) open.pop();
      else open.push(tag);
    }
  }

  return out;
}

/**
 * Highlight file text into per-line HTML fragments for read-only preview.
 * Unknown / oversized content falls back to escaped plaintext lines.
 */
export function highlightLines(path: string | null | undefined, text: string): string[] {
  if (!text) return [];

  const lineCount = text.split("\n").length;
  const tooLarge =
    text.length > MAX_HIGHLIGHT_CHARS || lineCount > MAX_HIGHLIGHT_LINES;
  const lang = tooLarge ? null : languageFromPath(path);

  let html: string;
  if (lang && hljs.getLanguage(lang)) {
    try {
      html = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
    } catch {
      html = escapeHtml(text);
    }
  } else {
    html = escapeHtml(text);
  }

  return splitHighlightedHtml(html);
}
