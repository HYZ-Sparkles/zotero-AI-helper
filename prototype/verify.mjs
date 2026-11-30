#!/usr/bin/env node
// 固化偏好面板原型的 Edge --dump-dom 测量；只读渲染，不启动 Zotero、不写截图。
// 原型截图用 PAGE=8，产品每页 20 条见 src/modules/prefs/modelList.ts 的 MODEL_PAGE_SIZE。
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const prototypePath = join(here, "preferences-redesign.html");
const modelListPath = join(
  here,
  "..",
  "src",
  "modules",
  "prefs",
  "modelList.ts",
);

const edgeCandidates = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
];
const edge = edgeCandidates.find((candidate) => existsSync(candidate));

function emit(report, failures) {
  globalThis.console.log(
    JSON.stringify({ ...report, ok: failures.length === 0 }),
  );
  for (const reason of failures) {
    globalThis.console.error(`verify: ${reason}`);
  }
  globalThis.process.exit(failures.length === 0 ? 0 : 1);
}

if (!edge) {
  globalThis.console.error(
    `verify: 找不到 Microsoft Edge，已尝试：${edgeCandidates.join("、")}`,
  );
  globalThis.process.exit(1);
}
if (!existsSync(prototypePath) || !existsSync(modelListPath)) {
  globalThis.console.error(
    `verify: 缺少被测文件 ${prototypePath} 或 ${modelListPath}`,
  );
  globalThis.process.exit(1);
}

const html = readFileSync(prototypePath, "utf8");
const prototypePageSize = Number(html.match(/const PAGE = (\d+);/)?.[1] ?? 0);
const productPageSize = Number(
  readFileSync(modelListPath, "utf8").match(/MODEL_PAGE_SIZE = (\d+)/)?.[1] ??
    0,
);

const profile = mkdtempSync(join(tmpdir(), "zah-prototype-verify-"));
let dom;
try {
  const result = spawnSync(
    edge,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-sandbox",
      `--user-data-dir=${profile}`,
      "--dump-dom",
      pathToFileURL(prototypePath).href,
    ],
    { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, windowsHide: true },
  );
  if (result.error || result.status !== 0) {
    globalThis.console.error(
      `verify: Edge --dump-dom 失败：${result.error?.message ?? result.stderr}`,
    );
    globalThis.process.exit(1);
  }
  dom = result.stdout;
} finally {
  rmSync(profile, { recursive: true, force: true });
}

// 原型把渲染模板写在同一段 <script> 里，--dump-dom 会把它一并输出；只在 #items 容器内计数。
const itemsStart = dom.indexOf('<div id="items">');
const pagerStart = dom.indexOf('<div class="pager">', itemsStart);
const itemsEnd = pagerStart === -1 ? dom.length : pagerStart;
const items = itemsStart === -1 ? "" : dom.slice(itemsStart, itemsEnd);
const count = (pattern) => (items.match(pattern) ?? []).length;
const firstScreenRows = count(/<label class="item[^"]*"[^>]*data-id=/g);
const badges = count(/<span class="tag(?: [^"]*)?">/g);
const pagination =
  dom.match(/<span id="pageInfo">([^<]*)<\/span>/)?.[1] ?? null;
const totalModels = Number(
  dom.match(/<span class="count" id="count">共 (\d+) 个/)?.[1] ?? 0,
);

const failures = [];
if (firstScreenRows !== prototypePageSize || firstScreenRows === 0) {
  failures.push(
    `首屏模型行数 ${firstScreenRows} 与原型每页 ${prototypePageSize} 不一致`,
  );
}
if (badges === 0) {
  failures.push("徽标数为 0");
}
if (productPageSize !== 20) {
  failures.push(`产品每页 ${productPageSize} 条，期望 20 条`);
}

emit(
  {
    file: "prototype/preferences-redesign.html",
    firstScreenRows,
    prototypePageSize,
    productPageSize,
    badges,
    pagination,
    totalModels,
  },
  failures,
);
