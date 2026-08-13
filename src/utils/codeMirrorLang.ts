import { StreamLanguage } from "@codemirror/language";
import type { Extension } from "@codemirror/state";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { xml } from "@codemirror/lang-xml";
import { yaml } from "@codemirror/lang-yaml";
import { c, cpp, csharp, dart, java, kotlin, objectiveC, scala } from "@codemirror/legacy-modes/mode/clike";
import { cmake } from "@codemirror/legacy-modes/mode/cmake";
import { diff } from "@codemirror/legacy-modes/mode/diff";
import { dockerFile } from "@codemirror/legacy-modes/mode/dockerfile";
import { go } from "@codemirror/legacy-modes/mode/go";
import { haskell } from "@codemirror/legacy-modes/mode/haskell";
import { lua } from "@codemirror/legacy-modes/mode/lua";
import { nginx } from "@codemirror/legacy-modes/mode/nginx";
import { perl } from "@codemirror/legacy-modes/mode/perl";
import { powerShell } from "@codemirror/legacy-modes/mode/powershell";
import { properties } from "@codemirror/legacy-modes/mode/properties";
import { r } from "@codemirror/legacy-modes/mode/r";
import { ruby } from "@codemirror/legacy-modes/mode/ruby";
import { sass } from "@codemirror/legacy-modes/mode/sass";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { standardSQL } from "@codemirror/legacy-modes/mode/sql";
import { swift } from "@codemirror/legacy-modes/mode/swift";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import { languageFromPath } from "./syntaxHighlight";

function stream(parser: Parameters<typeof StreamLanguage.define>[0]): Extension {
  return StreamLanguage.define(parser);
}

/** 按文件路径选择 CodeMirror 语言包；未知类型不加语法扩展。 */
export function languageSupportForPath(path: string | null | undefined): Extension {
  const id = languageFromPath(path);
  if (!id) return [];
  switch (id) {
    case "javascript":
      return javascript({ jsx: /\.jsx$/i.test(path ?? "") });
    case "typescript":
      return javascript({
        typescript: true,
        jsx: /\.tsx$/i.test(path ?? ""),
      });
    case "json":
      return json();
    case "xml":
      return /\.(vue|html?)$/i.test(path ?? "") ? html() : xml();
    case "html":
      return html();
    case "css":
      return css();
    case "less":
    case "scss":
      return stream(sass);
    case "markdown":
      return markdown();
    case "python":
      return python();
    case "rust":
      return rust();
    case "yaml":
      return yaml();
    case "dockerfile":
      return stream(dockerFile);
    case "cmake":
      return stream(cmake);
    case "makefile":
    case "bash":
    case "shell":
      return stream(shell);
    case "ini":
      return stream(properties);
    case "toml":
      return stream(toml);
    case "c":
      return stream(c);
    case "cpp":
      return stream(cpp);
    case "csharp":
      return stream(csharp);
    case "java":
      return stream(java);
    case "kotlin":
      return stream(kotlin);
    case "scala":
      return stream(scala);
    case "dart":
      return stream(dart);
    case "objectivec":
      return stream(objectiveC);
    case "go":
      return stream(go);
    case "sql":
      return stream(standardSQL);
    case "lua":
      return stream(lua);
    case "perl":
      return stream(perl);
    case "ruby":
      return stream(ruby);
    case "r":
      return stream(r);
    case "haskell":
      return stream(haskell);
    case "swift":
      return stream(swift);
    case "nginx":
      return stream(nginx);
    case "powershell":
      return stream(powerShell);
    case "diff":
      return stream(diff);
    default:
      return [];
  }
}
