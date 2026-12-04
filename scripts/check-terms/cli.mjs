#!/usr/bin/env node
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkText, parseGlossary } from "./core.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// 术语表是唯一规则来源；扫哪些文件写在这里，`GLOSSARY.md` 自身不在其中。
// TypeScript 只扫注释与标识符：字符串字面量是用户可见文案，不在术语检查范围内。
const TARGET_DIRS = [
  { path: "src", extensions: [".ts"], kind: "typescript" },
  { path: "test", extensions: [".ts"], kind: "typescript" },
  { path: "addon/locale", extensions: [".ftl"], kind: "prose" },
  { path: "docs", extensions: [".md"], kind: "prose" },
];
const TARGET_FILES = [];
const SKIPPED_DIRS = new Set(["node_modules", "build", ".scaffold"]);

function usage(problem) {
  if (problem) console.error(`check-terms：${problem}`);
  console.error("用法：check-terms [--path <前缀>]");
  process.exit(2);
}

function parseArgs(argv) {
  let prefix = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--path") {
      prefix = argv[i + 1];
      if (!prefix) usage("--path 后面要给前缀");
      i += 1;
      continue;
    }
    if (arg.startsWith("--path=")) {
      prefix = arg.slice("--path=".length);
      continue;
    }
    usage(`未知参数：${arg}`);
  }
  if (prefix === null) return { prefix: null };
  const normalized = prefix.replace(/\\/g, "/").replace(/\/+$/, "");
  if (!normalized) usage("--path 的前缀不能为空");
  return { prefix: normalized };
}

function collect(dirPath, extensions, kind, found) {
  for (const entry of readdirSync(join(root, dirPath), {
    withFileTypes: true,
  })) {
    const path = `${dirPath}/${entry.name}`;
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) collect(path, extensions, kind, found);
      continue;
    }
    if (extensions.some((extension) => entry.name.endsWith(extension))) {
      found.push({ path, kind });
    }
  }
}

function targets() {
  const found = [];
  for (const { path, extensions, kind } of TARGET_DIRS) {
    collect(path, extensions, kind, found);
  }
  found.push(...TARGET_FILES);
  return found.sort((left, right) => left.path.localeCompare(right.path));
}

function inPrefix(path, prefix) {
  if (prefix === null) return true;
  return path === prefix || path.startsWith(`${prefix}/`);
}

const { prefix } = parseArgs(process.argv.slice(2));
const glossary = parseGlossary(readFileSync(join(root, "GLOSSARY.md"), "utf8"));
const selected = targets().filter((target) => inPrefix(target.path, prefix));
if (selected.length === 0) usage(`没有匹配到要扫描的文件：${prefix}`);

const violations = [];
for (const { path, kind } of selected) {
  const text = readFileSync(join(root, path), "utf8");
  for (const violation of checkText(glossary, text, kind)) {
    violations.push({ path, ...violation });
  }
}

for (const { path, line, word, canonical, entry } of violations) {
  console.log(
    `${path}:${line} 「${word}」→「${canonical}」（出自「${entry}」的 _避免_）`,
  );
}
if (violations.length === 0) {
  console.log(`扫描 ${selected.length} 个文件，未发现违规。`);
  process.exit(0);
}
console.log(
  `扫描 ${selected.length} 个文件，发现 ${violations.length} 处违规。`,
);
process.exit(1);
