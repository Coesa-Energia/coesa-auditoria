import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import parser from "@typescript-eslint/parser";
import ts from "typescript";

const sourceExtensions = new Set(["ts", "tsx", "js", "jsx", "mjs", "cjs", "css", "json", "sh", "yml", "yaml"]);
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"])
  .toString()
  .split("\0")
  .filter(Boolean);
const failures = [];

for (const file of files) {
  const extension = file.split(".").pop();
  if (!sourceExtensions.has(extension) && file !== ".gitignore" && file !== ".githooks/pre-push") continue;
  if (!existsSync(file)) continue;
  const source = readFileSync(file, "utf8");
  const positions = [];

  if (["ts", "tsx", "js", "jsx", "mjs", "cjs"].includes(extension)) {
    const comments = parser.parseForESLint(source, {
      filePath: file,
      comment: true,
      ecmaVersion: "latest",
      sourceType: "module",
    }).ast.comments;
    positions.push(...comments
      .filter((comment) => !/^\*\s*@type\s*\{/.test(comment.value))
      .map((comment) => comment.range[0]));
  } else if (extension === "json") {
    const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, source);
    for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
      if (token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia) {
        positions.push(scanner.getTokenPos());
      }
    }
  } else if (extension === "css") {
    let quote = "";
    for (let index = 0; index < source.length; index++) {
      const char = source[index];
      if (quote) {
        if (char === "\\") index++;
        else if (char === quote) quote = "";
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === "/" && source[index + 1] === "*") {
        positions.push(index);
        index = source.indexOf("*/", index + 2);
        if (index < 0) throw new Error(`Unclosed CSS comment in ${file}`);
        index++;
      }
    }
  } else {
    let offset = 0;
    for (const [lineNumber, line] of source.split("\n").entries()) {
      let quote = "";
      for (let index = 0; index < line.length; index++) {
        if (line[index] === "\\" && quote !== "'") { index++; continue; }
        if (quote) { if (line[index] === quote) quote = ""; continue; }
        if (line[index] === "'" || line[index] === '"') { quote = line[index]; continue; }
        if (line[index] === "#" && (index === 0 || (file !== ".gitignore" && /\s/.test(line[index - 1])))) {
          if (!(lineNumber === 0 && index === 0 && line.startsWith("#!") && (extension === "sh" || file === ".githooks/pre-push"))) positions.push(offset + index);
          break;
        }
      }
      offset += line.length + 1;
    }
  }

  for (const position of positions) {
    failures.push(`${file}:${source.slice(0, position).split("\n").length}`);
  }
}

if (failures.length) {
  console.error(`Comments are forbidden in source and configuration:\n${failures.join("\n")}`);
  if (process.env.COMMENT_LINT_STRICT === "1") {
    process.exitCode = 1;
  } else {
    const shown = failures.slice(0, 10).join("%0A");
    const more = failures.length > 10 ? `%0A(+${failures.length - 10} ocorrencias, veja o log)` : "";
    console.log(`::warning title=Comentarios no codigo::${failures.length} ocorrencia(s). Aviso, nao bloqueia.%0A${shown}${more}`);
    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Aviso: comentarios no codigo\n\n${failures.length} ocorrencia(s). Nao bloqueia o PR.\n\n\`\`\`\n${failures.join("\n")}\n\`\`\`\n`);
    }
  }
}
