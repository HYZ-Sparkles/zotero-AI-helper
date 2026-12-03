#!/usr/bin/env node
// Seam 2 开发侧载编排：起本地假服务 → 构建 xpi → 侧载到隔离 profile →
// 打印手工验收清单。不进默认测试（见 docs/agents/seam2-runbook.md）。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.cwd();
const PORT = Number(process.env.SEAM2_PORT ?? 8787);
const BASE_URL = `http://127.0.0.1:${PORT}/v1`;

const REQUIRED_ENV_KEYS = [
  "ZOTERO_PLUGIN_ZOTERO_BIN_PATH",
  "ZOTERO_PLUGIN_PROFILE_PATH",
  "ZOTERO_PLUGIN_DATA_DIR",
];

function fail(message) {
  console.error(`seam2: ${message}`);
  process.exit(1);
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit", shell: true });
  if (result.status !== 0) {
    fail(`${command} ${args.join(" ")} 失败（退出码 ${result.status}）`);
  }
}

function requireIsolatedEnv() {
  const file = join(ROOT, ".env");
  if (!existsSync(file)) {
    fail(
      "缺少 .env：先复制 .env.example 并指向仓库外的隔离 profile / data 目录。",
    );
  }
  const text = readFileSync(file, "utf8");
  const missing = REQUIRED_ENV_KEYS.filter(
    (key) => !new RegExp(`^${key}\\s*=`, "m").test(text),
  );
  if (missing.length) {
    fail(
      `.env 缺少 ${missing.join("、")}：禁止指向用户主 profile / 主数据目录。`,
    );
  }
}

function waitForReady(child, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("假服务 10s 内未就绪")),
      timeoutMs,
    );
    child.stdout.on("data", (chunk) => {
      const text = String(chunk);
      process.stdout.write(text.replace(/^/gm, "[fake-openai] "));
      if (text.includes("listening on")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`假服务提前退出（code ${code}）`));
    });
  });
}

function printChecklist() {
  console.log(`
Seam 2 手工验收清单（详见 docs/agents/seam2-runbook.md）
  假服务接口地址：${BASE_URL}
  测试密钥：seam2-test-key
  模型名：seam2-echo

  1. 通用提问 → 流式回答 + 思考条 + 状态行
  2. 划选「问 AI」→ chip 页码 + 输入框聚焦 + 回答含选段标记
  3. 携带全文 → 回答含第 2 页标记（之后不再重复提取）
  4. 另一组模型配置 → 重问仍成功

  需人工制造条件的场景
  - 重启恢复、独立 Reader 无入口、320 / 372 / 620 无横向溢出、损坏恢复、密钥无明文

  证据位置
  - 请求落盘：.seam2/logs/requests.jsonl（Authorization 已脱敏）
  - 插件日志：.scaffold/logs/（server.debugOutputFile=true）
  - 插件数据：.env 中 ZOTERO_PLUGIN_DATA_DIR/zotero-ai-helper/
`);
}

async function main() {
  requireIsolatedEnv();
  const server = spawn(
    process.execPath,
    ["scripts/fake-openai/server.mjs", "--port", String(PORT)],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const stop = () => {
    if (!server.killed) {
      server.kill();
    }
  };
  process.on("SIGINT", () => {
    stop();
    process.exit(130);
  });
  process.on("exit", stop);

  try {
    await waitForReady(server);
    run("npm", ["run", "build"]);
    printChecklist();
    console.log("seam2: 启动 Zotero 侧载（Ctrl+C 结束）…");
    run("npm", ["start"]);
  } finally {
    stop();
  }
}

main().catch((error) => fail(error.message));
