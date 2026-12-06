#!/usr/bin/env node
// MOZ_HEADLESS 让 Zotero 保留窗口对象但不绘制；Windows CI 下跳过 scaffold 的 Linux Xvfb 准备。
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const COMPLETION_MARK = "Test run completed";
const INSTALL_MARK = "as a temporary add-on";
const TEST_OUTPUT_MARK = /→|✔|✖/;
const TAIL_LINES = 30;
const SHUTDOWN_POLL_MS = 2000;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
// Zotero 退出时写这个文件；scaffold 只在 tester 窗口回传结果后才收工，
// 所以它的 mtime 是「Zotero 已经不在了、但结果永远不会来」的唯一外部信号。
const SHUTDOWN_TIME_FILE = resolve(
  ".scaffold/test/profile/Telemetry.ShutdownTime.txt",
);

// worktree 不带 gitignored 的 .env，回退到主 checkout 只取二进制路径，不注入其它键。
function zoteroBinPath() {
  if (process.env.ZOTERO_PLUGIN_ZOTERO_BIN_PATH) {
    return process.env.ZOTERO_PLUGIN_ZOTERO_BIN_PATH;
  }
  const candidates = [resolve(process.cwd(), ".env")];
  const common = spawnSync("git", ["rev-parse", "--git-common-dir"], {
    encoding: "utf8",
  });
  if (common.status === 0 && common.stdout.trim()) {
    const gitDir = resolve(process.cwd(), common.stdout.trim());
    candidates.push(join(dirname(gitDir), ".env"));
  }
  for (const file of new Set(candidates)) {
    if (!existsSync(file)) continue;
    const match = readFileSync(file, "utf8").match(
      /^\s*ZOTERO_PLUGIN_ZOTERO_BIN_PATH\s*=\s*(.+?)\s*$/m,
    );
    if (match) return match[1].replace(/^["']|["']$/g, "");
  }
  return undefined;
}

function mtimeOrZero(file) {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

function formatMtime(mtime) {
  return mtime === 0
    ? "（启动时该文件不存在）"
    : new Date(mtime).toLocaleString();
}

const env = { ...process.env, MOZ_HEADLESS: "1" };
if (process.platform === "win32") {
  env.ZOTERO_SETUP_COMPLETE = "1";
}
const bin = zoteroBinPath();
if (bin) {
  env.ZOTERO_PLUGIN_ZOTERO_BIN_PATH = bin;
}

const timeoutMs = Number(process.env.ZAH_E2E_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
const startedAt = Date.now();
const shutdownMtimeAtStart = mtimeOrZero(SHUTDOWN_TIME_FILE);

let buffer = "";
let pendingLine = "";
let installed = false;
let firstTestOutputAt;
let settled = false;
let timeoutTimer;
let pollTimer;

const child = spawn("npm test", {
  env,
  shell: true,
  stdio: ["inherit", "pipe", "pipe"],
  // 非 Windows 走独立进程组，保底退出时整组杀掉，不留下 npm / Zotero。
  detached: process.platform !== "win32",
});

function elapsedMs() {
  return Date.now() - startedAt;
}

function scanLine(line) {
  if (line.includes(INSTALL_MARK)) {
    installed = true;
  } else if (
    installed &&
    firstTestOutputAt === undefined &&
    TEST_OUTPUT_MARK.test(line)
  ) {
    // scaffold 装完 addon 才打开 tester 窗口，其后首个 mocha 标记行即首条用例输出。
    firstTestOutputAt = elapsedMs();
  }
}

function record(target, chunk) {
  target.write(chunk);
  const text = chunk.toString("utf8");
  buffer += text;
  pendingLine += text;
  const lines = pendingLine.split("\n");
  pendingLine = lines.pop() ?? "";
  for (const line of lines) scanLine(line);
}

function tailText() {
  return buffer.split("\n").slice(-TAIL_LINES).join("\n");
}

function reportFirstTestOutput() {
  if (firstTestOutputAt === undefined) {
    console.log(
      `e2e: 首条用例输出未出现（已运行 ${Math.round(elapsedMs() / 1000)} 秒）`,
    );
  } else {
    console.log(
      `e2e: 首条用例输出在启动后 ${(firstTestOutputAt / 1000).toFixed(1)} 秒`,
    );
  }
}

function killTree() {
  if (child.pid === undefined) return;
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
    });
  } else {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // 进程组已自行退出
    }
  }
}

function fail(diagnostic) {
  if (settled) return;
  settled = true;
  clearTimeout(timeoutTimer);
  clearTimeout(pollTimer);
  for (const line of diagnostic) console.log(line);
  console.log(`e2e: 最后 ${TAIL_LINES} 行输出：`);
  console.log(tailText());
  reportFirstTestOutput();
  killTree();
  process.exit(1);
}

// scaffold 每次跑测试都 emptyDir 清空 profile，文件消失（mtime 0）属正常，
// 只有它重新出现才说明 Zotero 真的退出过。
function shutdownTimeChange() {
  const mtime = mtimeOrZero(SHUTDOWN_TIME_FILE);
  if (mtime === 0 || mtime === shutdownMtimeAtStart) return undefined;
  return mtime;
}

function selfQuitDiagnostic(mtime) {
  return [
    `e2e: Zotero 已自行退出：${SHUTDOWN_TIME_FILE} 的写入时间从 ${formatMtime(
      shutdownMtimeAtStart,
    )} 变为 ${new Date(mtime).toLocaleString()}，但输出里没有「${COMPLETION_MARK}」。`,
    "e2e: tester 等待 Zotero.ZoteroAIHelper.data.initialized 最多 10 秒，超时后 bootstrap 调 Zotero.Utilities.Internal.quit(0) 自退；scaffold 察觉不到就会一直等结果。",
    "e2e: Zotero 刚升级、或测试数据目录需要升级时，首跑可能这样；重跑一次通常就正常。",
  ];
}

function pollShutdown() {
  const mtime = shutdownTimeChange();
  if (mtime !== undefined && !buffer.includes(COMPLETION_MARK)) {
    fail(selfQuitDiagnostic(mtime));
  }
  if (!settled) pollTimer = setTimeout(pollShutdown, SHUTDOWN_POLL_MS);
}

child.stdout.on("data", (chunk) => record(process.stdout, chunk));
child.stderr.on("data", (chunk) => record(process.stderr, chunk));

child.on("error", (error) => {
  fail([`e2e: 启动 npm test 失败：${error.message}`]);
});

child.on("close", (code) => {
  if (settled) return;
  clearTimeout(timeoutTimer);
  clearTimeout(pollTimer);
  if (buffer.includes(COMPLETION_MARK)) {
    settled = true;
    reportFirstTestOutput();
    process.exit(code ?? 1);
  }
  const mtime = shutdownTimeChange();
  fail(
    mtime === undefined
      ? [
          `e2e: 子进程以退出码 ${code} 结束，但输出里没有「${COMPLETION_MARK}」，按失败处理。`,
        ]
      : selfQuitDiagnostic(mtime),
  );
});

timeoutTimer = setTimeout(() => {
  fail([
    `e2e: 超时：npm test 已运行 ${Math.round(timeoutMs / 1000)} 秒，仍未出现「${COMPLETION_MARK}」，已杀掉整个进程树。`,
    `e2e: 超时上限默认 10 分钟，可用 ZAH_E2E_TIMEOUT_MS 覆盖（当前 ${timeoutMs} ms）。`,
  ]);
}, timeoutMs);

pollShutdown();
