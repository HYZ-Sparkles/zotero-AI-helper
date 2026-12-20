#!/usr/bin/env node
// MOZ_HEADLESS 让 Zotero 保留窗口对象但不绘制；Windows CI 下跳过 scaffold 的 Linux Xvfb 准备。
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  CHAIN_BAD_REQUEST_BODY,
  CHAIN_BAD_REQUEST_MARKER,
  CHAIN_ROUTE_PREFIX,
  CHAIN_SLOW_CHUNK_DELAY_MS,
  CHAIN_SLOW_CHUNKS,
  CHAIN_SLOW_MARKER,
  DEFAULT_ANSWER_TEXT,
  IME_ANSWER_DELAY_MS,
  IME_ROUTE_PREFIX,
  MARKER_ANSWERS,
  MODEL_ANSWERS,
  MODEL_LIST_DATA,
  REASONING_ROUTES,
  SELECTION_CHUNK_DELAY_MS,
  SELECTION_ROUTE_PREFIX,
  WIDE_CHUNK_DELAY_MS,
  WIDE_ROUTE_PREFIX,
  WIDE_TABLE_CHUNKS,
  chainAnswerText,
  imeAnswerText,
  selectionAnswerChunks,
  selectionPageTextEvidence,
} from "./answerServerFixtures.mjs";
import { ANSWER_SERVER_PORT } from "./answerServerPort.mjs";
import { decideOnShutdownPoll, SHUTDOWN_GRACE_MS } from "./e2eShutdown.mjs";
import {
  RESTART_HANDOFF_DIR,
  RESTART_HANDOFF_FILE,
  RESTART_PHASE_A,
  RESTART_PHASE_B,
  RESTART_PHASE_ENV,
} from "./restartHandoff.mjs";
import {
  clearPhaseSnapshot,
  PHASE_SNAPSHOT_DIR,
  snapshotTesterState,
} from "./restartPhase.mjs";

const COMPLETION_MARK = "Test run completed";
const COMPLETION_COUNTS =
  /Test run completed - (\d+) passed(?:, (\d+) failed)?/;
const INSTALL_MARK = "as a temporary add-on";
const TEST_OUTPUT_MARK = /→|✔|✖/;
const TAIL_LINES = 30;
const SHUTDOWN_POLL_MS = 2000;
// cpSync 只保留到毫秒，同一文件的亚毫秒差不是变化；真自退的 mtime 差一个启动周期（秒级）。
const SHUTDOWN_MTIME_TOLERANCE_MS = 1000;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const ZOTERO_LOG_DIR = resolve(".scaffold/logs");
const ZOTERO_LOG_TAIL_LINES = 40;
const ZOTERO_LOG_LINE_MAX = 200;

/** 两阶段重启：阶段 A 写交接状态并快照，阶段 B 读回并断言重启后恢复。 */
const PHASES = [{ name: RESTART_PHASE_A }, { name: RESTART_PHASE_B }];
// Zotero 退出时写这个文件；scaffold 只在 tester 窗口回传结果后才收工，
// 所以它的 mtime 是「Zotero 已经不在了、但结果永远不会来」的唯一外部信号。
const SHUTDOWN_TIME_FILE = resolve(
  ".scaffold/test/profile/Telemetry.ShutdownTime.txt",
);
// 阶段 B 的基线还要看阶段 A 的快照：恢复快照会把快照的 mtime 写回 .scaffold，
// 只拿残留做基线时，快照比残留新就会把「恢复快照」误报成「Zotero 已自行退出」。
const SNAPSHOT_SHUTDOWN_FILE = resolve(
  PHASE_SNAPSHOT_DIR,
  "profile",
  basename(SHUTDOWN_TIME_FILE),
);
const RESULT_FILE = resolve(".e2e/last-run.json");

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

function zoteroVersionBanner(binPath) {
  if (!binPath) {
    return "e2e: Zotero 版本 未知（未找到 ZOTERO_PLUGIN_ZOTERO_BIN_PATH）";
  }
  const ini = join(dirname(binPath), "app", "application.ini");
  if (!existsSync(ini)) {
    return `e2e: Zotero 版本 未知（未找到 ${ini}）`;
  }
  let match;
  try {
    match = readFileSync(ini, "utf8").match(/^Version=(.+)$/m);
  } catch (error) {
    return `e2e: Zotero 版本 未知（读取 ${ini} 失败：${error.code ?? error.message}）`;
  }
  if (!match) {
    return `e2e: Zotero 版本 未知（${ini} 缺少 Version= 行）`;
  }
  return `e2e: Zotero 版本 ${match[1].trim()}（${binPath}）`;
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

/**
 * 侧边栏发送成功路径要用真 `fetch` 打真 HTTP：脚本化 transport 返回的 promise
 * 在插件侧不会兑现（跨 compartment 的 resolve 无反应），只有服务端真发 SSE 才测得到。
 * 端口与测试侧共用 `scripts/answerServerPort.mjs`，应答文案与 `scripts/answerServerFixtures.mjs`。
 */
const TITLE_TEXT = "注意力机制入门";
// `/broken/` 路径分两次推正文，随后直接销毁连接（不发 `[DONE]`），模拟流中途断开；
// 带 assistant 消息的请求（断流之后的下一次提问）改为把那些消息原样回放后正常收尾。
const BROKEN_CHUNKS = ["断流前的", "半截回答"];
const BROKEN_CHUNK_DELAY_MS = 150;
const BROKEN_DESTROY_DELAY_MS = 600;
// 思考过程路径：先发思考过程，隔一段再发正文，让用例来得及断言流式中的展开状态。
const REASONING_DELAY_MS = 150;
const REASONING_ANSWER_DELAY_MS = 900;

/** 断流用例要能核对「下一轮发的是半截正文」，请求体打到 stdout 供人查看。 */
function logBrokenRequest(parsed) {
  console.log(`e2e: /broken/ 请求 messages=${JSON.stringify(parsed.messages)}`);
}

function sseAnswerChunk(content) {
  return `data: ${JSON.stringify({
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
  })}\n\n`;
}

function sseReasoningChunk(field, content) {
  return `data: ${JSON.stringify({
    choices: [{ index: 0, delta: { [field]: content }, finish_reason: null }],
  })}\n\n`;
}

/** 请求体里最后一条 user 消息。 */
function lastUserMessage(parsed) {
  const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
  const users = messages.filter((message) => message?.role === "user");
  return users[users.length - 1];
}

/** 一条消息的文本；多模态 content 只取 text 段。 */
function messageText(message) {
  const content = message?.content;
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
}

/** 请求体里最后一条 user 消息的文本。 */
function lastUserText(parsed) {
  return messageText(lastUserMessage(parsed));
}

/** 请求体全部消息的文本：文献全文进的是 system，标记句可能落在那里。 */
function allMessagesText(parsed) {
  const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
  return messages.map(messageText).join("\n");
}

/**
 * 标记句优先于 model：标记句证明回答来自全文的哪一处，与当时选的是哪个模型无关。
 * model 分派的回答本身就是「请求体 model 字段正确」的证据。
 */
function answerFor(parsed) {
  const text = allMessagesText(parsed);
  for (const [marker, answer] of Object.entries(MARKER_ANSWERS)) {
    if (text.includes(marker)) {
      return answer;
    }
  }
  return MODEL_ANSWERS[parsed.model] ?? DEFAULT_ANSWER_TEXT;
}

/** 断流之后的下一次提问带回了 assistant 消息，说明客户端把半截回答当历史发回来了。 */
function replayedAssistantMessages(parsed) {
  const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
  return messages.filter((message) => message?.role === "assistant");
}

// `/fail/` 一律回 429 与 OpenAI 形状的错误体：零内容失败的一轮不该留在对话里。
// 先挂一会儿再回，让「发送后输入区被清空」在 DOM 上可观察。
const FAIL_DELAY_MS = 300;
const FAIL_BODY = { error: { message: "rate limited" } };

/** 零内容失败用例要核对「提问退回输入区」，请求体打到 stdout 供人查看。 */
function logFailRequest(parsed) {
  console.log(`e2e: /fail/ 请求 messages=${JSON.stringify(parsed.messages)}`);
}

/** `/chain/` 正常回答要回显的材料：页码标签与附图张数都从请求体里读。 */
function chainFactsOf(parsed, requests) {
  const page = lastUserText(parsed).match(/第 (\d+) 页选中文字/);
  const content = lastUserMessage(parsed)?.content;
  const imageCount = Array.isArray(content)
    ? content.filter((part) => part?.type === "image_url").length
    : 0;
  return { requests, selectionPage: page ? Number(page[1]) : null, imageCount };
}

/** 图片的 data URL 太长，只把「第几次请求 + 材料摘要」打到 stdout。 */
function logChainRequest(facts) {
  console.log(
    `e2e: /chain/ 第 ${facts.requests} 次请求 选中文字页=${
      facts.selectionPage ?? "无"
    } 图片=${facts.imageCount} 张`,
  );
}

/** 客户端点停止后连接已断：后续定时写入直接跳过，免得整轮用例被写已关连接打断。 */
function writeLive(response, text) {
  if (response.writableEnded || response.destroyed) {
    return;
  }
  try {
    if (text === null) {
      response.end();
    } else {
      response.write(text);
    }
  } catch {
    return;
  }
}

/** 推完正文块后发 `[DONE]` 并收尾；客户端可能已断开，所以经 `writeLive` 兜住。 */
function finishStream(response, ...chunks) {
  for (const chunk of chunks) writeLive(response, chunk);
  writeLive(response, "data: [DONE]\n\n");
  writeLive(response, null);
}

function startAnswerServer(onError) {
  let chainRequests = 0;
  let imeRequests = 0;
  let selectionRequests = 0;
  const server = http.createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const parsed = {};
      try {
        Object.assign(parsed, JSON.parse(body || "{}"));
      } catch {
        // 非 JSON 请求体按流式请求处理
      }
      const model = JSON.stringify(parsed.model);
      console.log(
        `e2e: 应答服务收到 ${request.method} ${request.url} stream=${String(
          parsed.stream,
        )} model=${model} body=${body.length}`,
      );
      if (request.url.includes("/fail/")) {
        logFailRequest(parsed);
        setTimeout(() => {
          response.writeHead(429, { "content-type": "application/json" });
          response.end(JSON.stringify(FAIL_BODY));
        }, FAIL_DELAY_MS);
        return;
      }
      // `GET /models` 没有请求体、`stream` 为 undefined，必须在非流式与流式分支之前分派。
      if (request.method === "GET" && request.url.endsWith("/models")) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ object: "list", data: MODEL_LIST_DATA }));
        return;
      }
      if (parsed.stream === false) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            id: "chatcmpl-title",
            object: "chat.completion",
            model: "answer-server",
            choices: [
              {
                index: 0,
                message: { role: "assistant", content: TITLE_TEXT },
              },
            ],
          }),
        );
        return;
      }
      // `/chain/` 的 400 要在写 200 之前定状态码，所以先分派再写头。
      const chainFacts = request.url.includes(CHAIN_ROUTE_PREFIX)
        ? chainFactsOf(parsed, (chainRequests += 1))
        : null;
      if (chainFacts) {
        logChainRequest(chainFacts);
        if (lastUserText(parsed).includes(CHAIN_BAD_REQUEST_MARKER)) {
          setTimeout(() => {
            response.writeHead(400, { "content-type": "application/json" });
            response.end(JSON.stringify(CHAIN_BAD_REQUEST_BODY));
          }, FAIL_DELAY_MS);
          return;
        }
      }
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
      });
      // 慢流分块推，留出足够长的窗口给用例真实点击停止按钮。
      if (chainFacts) {
        if (lastUserText(parsed).includes(CHAIN_SLOW_MARKER)) {
          CHAIN_SLOW_CHUNKS.forEach((content, index) => {
            setTimeout(
              () => writeLive(response, sseAnswerChunk(content)),
              CHAIN_SLOW_CHUNK_DELAY_MS * (index + 1),
            );
          });
          setTimeout(
            () => finishStream(response),
            CHAIN_SLOW_CHUNK_DELAY_MS * (CHAIN_SLOW_CHUNKS.length + 1),
          );
          return;
        }
        setTimeout(
          () =>
            finishStream(response, sseAnswerChunk(chainAnswerText(chainFacts))),
          200,
        );
        return;
      }
      // 输入法用例只要「本路由收到第几次请求」，与 `/chain/` 的计数互不影响。
      if (request.url.includes(IME_ROUTE_PREFIX)) {
        imeRequests += 1;
        const requests = imeRequests;
        console.log(`e2e: /ime/ 第 ${requests} 次请求`);
        setTimeout(
          () => finishStream(response, sseAnswerChunk(imeAnswerText(requests))),
          IME_ANSWER_DELAY_MS,
        );
        return;
      }
      // 划选全链路：第一块报序号与所在页页文本的证据，第二块是标记句分派的回答；
      // 慢流留出再次划选的窗口。
      if (request.url.includes(SELECTION_ROUTE_PREFIX)) {
        selectionRequests += 1;
        const requests = selectionRequests;
        const pageText = selectionPageTextEvidence(lastUserText(parsed));
        console.log(
          `e2e: /selection/ 第 ${requests} 次请求 页文本=${pageText}`,
        );
        const chunks = selectionAnswerChunks(
          requests,
          answerFor(parsed),
          pageText,
        );
        chunks.forEach((content, index) => {
          setTimeout(
            () => writeLive(response, sseAnswerChunk(content)),
            SELECTION_CHUNK_DELAY_MS * (index + 1),
          );
        });
        setTimeout(
          () => finishStream(response),
          SELECTION_CHUNK_DELAY_MS * (chunks.length + 1),
        );
        return;
      }
      // 侧边栏宽度用例：分块推一张列数很多的长表格，留出「表格已上屏、回答未结束」的窗口。
      if (request.url.includes(WIDE_ROUTE_PREFIX)) {
        WIDE_TABLE_CHUNKS.forEach((content, index) => {
          setTimeout(
            () => writeLive(response, sseAnswerChunk(content)),
            WIDE_CHUNK_DELAY_MS * (index + 1),
          );
        });
        setTimeout(
          () => finishStream(response),
          WIDE_CHUNK_DELAY_MS * (WIDE_TABLE_CHUNKS.length + 1),
        );
        return;
      }
      if (request.url.includes("/broken/")) {
        logBrokenRequest(parsed);
        const replayed = replayedAssistantMessages(parsed);
        if (replayed.length) {
          // 把回放的 assistant 消息原样当正文返回，用例据此断言半截内容真的发回来了。
          finishStream(response, sseAnswerChunk(JSON.stringify(replayed)));
          return;
        }
        BROKEN_CHUNKS.forEach((content, index) => {
          setTimeout(
            () => {
              response.write(sseAnswerChunk(content));
            },
            BROKEN_CHUNK_DELAY_MS * (index + 1),
          );
        });
        // 状态码仍是 200：客户端看到的差别只在连接被销毁、没有 `[DONE]`。
        setTimeout(() => response.destroy(), BROKEN_DESTROY_DELAY_MS);
        return;
      }
      // 思考过程先到、正文后到，中间那段时间正是「流式中默认展开」的可观察窗口。
      const reasoningRoute = REASONING_ROUTES.find((route) =>
        request.url.includes(route.prefix),
      );
      if (reasoningRoute) {
        setTimeout(() => {
          response.write(
            sseReasoningChunk(reasoningRoute.field, reasoningRoute.text),
          );
        }, REASONING_DELAY_MS);
        setTimeout(
          () => finishStream(response, sseAnswerChunk(answerFor(parsed))),
          REASONING_ANSWER_DELAY_MS,
        );
        return;
      }
      // 先挂 400ms，让「提问先上屏」与「回答到齐」在 DOM 上分得开。
      setTimeout(
        () => finishStream(response, sseAnswerChunk(answerFor(parsed))),
        400,
      );
    });
  });
  server.on("error", onError);
  server.listen(ANSWER_SERVER_PORT, "127.0.0.1");
  return server;
}

const env = { ...process.env, MOZ_HEADLESS: "1" };
if (process.platform === "win32") {
  env.ZOTERO_SETUP_COMPLETE = "1";
}
const bin = zoteroBinPath();
if (bin) {
  env.ZOTERO_PLUGIN_ZOTERO_BIN_PATH = bin;
}

/** 每个阶段各自计时：到点只杀掉当前阶段的进程树。 */
const phaseTimeoutMs =
  Number(process.env.ZAH_E2E_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;
const startedAt = Date.now();
const phaseResults = [];
const handoffFile = resolve(RESTART_HANDOFF_DIR, RESTART_HANDOFF_FILE);

// 当前阶段的状态：输出缓冲、计数与退出时间基线都由它持有，阶段之间不继承。
let phase = null;
let answerServer = null;

function totalElapsedMs() {
  return Date.now() - startedAt;
}

function scanLine(state, line) {
  if (line.includes(INSTALL_MARK)) {
    state.installed = true;
  } else if (
    state.installed &&
    state.firstTestOutputAt === undefined &&
    TEST_OUTPUT_MARK.test(line)
  ) {
    // scaffold 装完 addon 才打开 tester 窗口，其后首个 mocha 标记行即首条用例输出。
    state.firstTestOutputAt = Date.now() - state.startedAt;
  }
}

function record(state, target, chunk) {
  target.write(chunk);
  const text = chunk.toString("utf8");
  state.buffer += text;
  state.pendingLine += text;
  const lines = state.pendingLine.split("\n");
  state.pendingLine = lines.pop() ?? "";
  for (const line of lines) scanLine(state, line);
}

function tailText(state) {
  return state.buffer.split("\n").slice(-TAIL_LINES).join("\n");
}

function reportFirstTestOutput(state) {
  if (state.firstTestOutputAt === undefined) {
    console.log(
      `e2e: 阶段 ${state.name} 的首条用例输出未出现（已运行 ${Math.round(
        (Date.now() - state.startedAt) / 1000,
      )} 秒）`,
    );
  } else {
    console.log(
      `e2e: 阶段 ${state.name} 的首条用例输出在启动后 ${(
        state.firstTestOutputAt / 1000
      ).toFixed(1)} 秒`,
    );
  }
}

function testCounts(state) {
  const match = state.buffer.match(COMPLETION_COUNTS);
  return {
    passed: match ? Number(match[1]) : 0,
    failedCount: match?.[2] ? Number(match[2]) : 0,
  };
}

function failedLines(state) {
  return state.buffer
    .split("\n")
    .map((line) => line.trimStart())
    .filter((line) => line.startsWith("✖"));
}

function phaseResult(state, ok) {
  const { passed } = testCounts(state);
  return {
    name: state.name,
    ok,
    passed,
    failed: failedLines(state),
    elapsedMs: Date.now() - state.startedAt,
    firstTestOutputMs: state.firstTestOutputAt ?? null,
  };
}

// 写不进去只打日志：结果文件是给人/agent 看的，不该改掉测试本身的退出码。
function writeResult(ok) {
  const result = {
    ok,
    passed: phaseResults.reduce((sum, entry) => sum + entry.passed, 0),
    failed: phaseResults.flatMap((entry) => entry.failed),
    elapsedMs: totalElapsedMs(),
    firstTestOutputMs: phaseResults[0]?.firstTestOutputMs ?? null,
    finishedAt: new Date().toISOString(),
    phases: phaseResults,
  };
  try {
    mkdirSync(dirname(RESULT_FILE), { recursive: true });
    writeFileSync(RESULT_FILE, `${JSON.stringify(result, null, 2)}\n`);
    const seconds = (result.elapsedMs / 1000).toFixed(1);
    const counts = phaseResults
      .map((entry) => `${entry.name}: ${entry.passed} passed`)
      .join(" / ");
    console.log(
      `e2e: 结果写入 .e2e/last-run.json（${counts}，共 ${seconds} 秒）`,
    );
  } catch (error) {
    console.log(`e2e: 写 .e2e/last-run.json 失败：${error.message}`);
  }
}

function killTree(child) {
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
  for (const line of diagnostic) console.log(line);
  if (phase) {
    console.log(`e2e: 阶段 ${phase.name} 的最后 ${TAIL_LINES} 行输出：`);
    console.log(tailText(phase));
    reportFirstTestOutput(phase);
  }
  writeResult(false);
  answerServer?.close();
  process.exit(1);
}

/** 阶段 B 的基线取快照与残留的较大者：profile 会被快照覆盖，而目录里可能还留着上一次的残留。 */
function shutdownBaseline(name) {
  if (name !== RESTART_PHASE_B) {
    return mtimeOrZero(SHUTDOWN_TIME_FILE);
  }
  // 残留可能是上一次阶段 B 自己写的退出时间（比快照晚一个阶段），取较大者才不会把它当成这次的自退。
  return Math.max(
    mtimeOrZero(SNAPSHOT_SHUTDOWN_FILE),
    mtimeOrZero(SHUTDOWN_TIME_FILE),
  );
}

// scaffold 每次跑测试都 emptyDir 清空 profile，文件消失（mtime 0）属正常，
// 只有它重新出现才说明 Zotero 真的退出过。基线按阶段重取；
// 阶段 B 单跑时 profile 来自快照，写入时间可能比基线更早，所以只认「比基线新」。
function shutdownTimeChange(state) {
  const mtime = mtimeOrZero(SHUTDOWN_TIME_FILE);
  if (
    mtime === 0 ||
    mtime <= state.shutdownMtimeAtStart + SHUTDOWN_MTIME_TOLERANCE_MS
  ) {
    return undefined;
  }
  return mtime;
}

function describeMtime(mtime) {
  return mtime === 0 ? "文件不存在" : new Date(mtime).toLocaleString();
}

function latestZoteroLog() {
  try {
    const logs = readdirSync(ZOTERO_LOG_DIR)
      .filter((name) => /^zotero-.*\.log$/.test(name))
      .map((name) => join(ZOTERO_LOG_DIR, name))
      .sort((a, b) => mtimeOrZero(b) - mtimeOrZero(a));
    return logs[0];
  } catch {
    return undefined;
  }
}

function zoteroLogTail(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    return [`e2e: 读 ${file} 失败：${error.message}`];
  }
  return text
    .split(/\r?\n/)
    .slice(-ZOTERO_LOG_TAIL_LINES)
    .map((line) => line.slice(0, ZOTERO_LOG_LINE_MAX));
}

function zoteroProcessLines() {
  if (process.platform !== "win32") {
    return ["e2e: 非 Windows，跳过 tasklist。"];
  }
  const result = spawnSync("tasklist", ["/FI", "IMAGENAME eq zotero.exe"], {
    encoding: "utf8",
  });
  if (result.error || result.status !== 0) {
    return [
      `e2e: tasklist 失败：${result.error?.message ?? `退出码 ${result.status}`}`,
    ];
  }
  const lines = (result.stdout ?? "")
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  return [
    `e2e: tasklist /FI "IMAGENAME eq zotero.exe" 输出 ${lines.length} 行：${lines.join(" | ")}`,
  ];
}

function timeoutDiagnostic(state) {
  const lines = [
    `e2e: 阶段 ${state.name} 超时：npm test 已运行 ${Math.round(
      phaseTimeoutMs / 1000,
    )} 秒仍未结束，已杀掉整个进程树。`,
    `e2e: 每个阶段的上限默认 10 分钟，可用 ZAH_E2E_TIMEOUT_MS 覆盖（当前 ${phaseTimeoutMs} ms）。`,
    `e2e: 超时现场：完成标记${state.buffer.includes(COMPLETION_MARK) ? "已出现" : "未出现"}，失败数 ${testCounts(state).failedCount}。`,
    `e2e: ${SHUTDOWN_TIME_FILE} 的写入时间：启动基线 ${formatMtime(
      state.shutdownMtimeAtStart,
    )}，当前 ${describeMtime(mtimeOrZero(SHUTDOWN_TIME_FILE))}。`,
    ...zoteroProcessLines(),
  ];
  const log = latestZoteroLog();
  if (log === undefined) {
    lines.push(`e2e: 没有找到 ${ZOTERO_LOG_DIR}/zotero-*.log。`);
  } else {
    lines.push(`e2e: ${log} 的最后 ${ZOTERO_LOG_TAIL_LINES} 行：`);
    lines.push(...zoteroLogTail(log));
  }
  return lines;
}

function selfQuitDiagnostic(state, mtime) {
  return [
    `e2e: 阶段 ${state.name}：Zotero 已自行退出：${SHUTDOWN_TIME_FILE} 的写入时间从 ${formatMtime(
      state.shutdownMtimeAtStart,
    )} 变为 ${new Date(mtime).toLocaleString()}，但输出里没有「${COMPLETION_MARK}」。`,
    "e2e: tester 等待 Zotero.ZoteroAIHelper.data.initialized 最多 10 秒，超时后 bootstrap 调 Zotero.Utilities.Internal.quit(0) 自退；scaffold 察觉不到就会一直等结果。",
    "e2e: Zotero 刚升级、或测试数据目录需要升级时，首跑可能这样；重跑一次通常就正常。",
  ];
}

/** 跑一个阶段的 `npm test`；成功时 resolve 该阶段的结果，失败时带着诊断信息 resolve。 */
function runPhase(state) {
  return new Promise((resolve) => {
    let settled = false;
    let timeoutTimer;
    let pollTimer;
    let settlingSince;

    const finish = (outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      clearTimeout(pollTimer);
      resolve(outcome);
    };

    const failWith = (diagnostic) => {
      const result = phaseResult(state, false);
      killTree(child);
      finish({ ok: false, result, diagnostic });
    };

    // Zotero 已退出、完成标记已到，但 `close` 迟迟不来（scaffold 只监听 close，
    // 孙进程握着 stdio 管道时永不触发）：宽限期后强收，按测试结果判定。
    const settleAfterShutdown = () => {
      const diagnostic = [
        `e2e: 阶段 ${state.name}：Zotero 已退出（${basename(
          SHUTDOWN_TIME_FILE,
        )} 已更新），但 npm test 在 ${
          SHUTDOWN_GRACE_MS / 1000
        } 秒内没有结束，已结束进程树，按测试结果判定。`,
      ];
      const result = phaseResult(state, testCounts(state).failedCount === 0);
      killTree(child);
      if (!result.ok) {
        finish({ ok: false, result, diagnostic });
        return;
      }
      for (const line of diagnostic) console.log(line);
      reportFirstTestOutput(state);
      finish({ ok: true, result, diagnostic: [] });
    };

    const child = spawn("npm test", {
      // 每次 spawn 一个新进程，`zotero-plugin.config.ts` 因此读到本阶段的 test.entries。
      env: { ...env, [RESTART_PHASE_ENV]: state.name },
      shell: true,
      stdio: ["inherit", "pipe", "pipe"],
      // 非 Windows 走独立进程组，保底退出时整组杀掉，不留下 npm / Zotero。
      detached: process.platform !== "win32",
    });

    child.stdout.on("data", (chunk) => record(state, process.stdout, chunk));
    child.stderr.on("data", (chunk) => record(state, process.stderr, chunk));

    child.on("error", (error) => {
      failWith([
        `e2e: 阶段 ${state.name}：启动 npm test 失败：${error.message}`,
      ]);
    });

    child.on("close", (code) => {
      if (settled) return;
      if (state.buffer.includes(COMPLETION_MARK)) {
        const result = phaseResult(state, testCounts(state).failedCount === 0);
        reportFirstTestOutput(state);
        finish({ ok: result.ok, result, diagnostic: [] });
        return;
      }
      const mtime = shutdownTimeChange(state);
      failWith(
        mtime === undefined
          ? [
              `e2e: 阶段 ${state.name}：子进程以退出码 ${code} 结束，但输出里没有「${COMPLETION_MARK}」，按失败处理。`,
            ]
          : selfQuitDiagnostic(state, mtime),
      );
    });

    timeoutTimer = setTimeout(() => {
      failWith(timeoutDiagnostic(state));
    }, phaseTimeoutMs);

    const poll = () => {
      if (settled) return;
      const mtime = shutdownTimeChange(state);
      const decision = decideOnShutdownPoll({
        shutdownMtime: mtime,
        hasCompletionMark: state.buffer.includes(COMPLETION_MARK),
      });
      if (decision === "self-quit") {
        failWith(selfQuitDiagnostic(state, mtime));
        return;
      }
      if (decision === "settling") {
        if (settlingSince === undefined) settlingSince = Date.now();
        if (Date.now() - settlingSince >= SHUTDOWN_GRACE_MS) {
          settleAfterShutdown();
          return;
        }
      }
      pollTimer = setTimeout(poll, SHUTDOWN_POLL_MS);
    };
    poll();
  });
}

/**
 * 默认两阶段：阶段 A 跑现有套件并把交接状态写进阶段文件，退出后快照隔离 profile 与数据目录；
 * 阶段 B 只跑重启用例，靠 test:init hook 把快照恢复回来。`ZAH_E2E_PHASE=a|b` 只跑一个阶段，
 * 供迭代时省时间——阶段 B 单跑需要上一次两阶段留下的快照。
 */
async function main() {
  console.log(zoteroVersionBanner(bin));
  const requested = process.env[RESTART_PHASE_ENV];
  const selected = requested
    ? PHASES.filter((candidate) => candidate.name === requested)
    : PHASES;
  if (selected.length === 0) {
    fail([
      `e2e: ${RESTART_PHASE_ENV}=${requested} 不是已知阶段（只能是 ${PHASES.map(
        (candidate) => candidate.name,
      ).join(" 或 ")}）。`,
    ]);
    return;
  }

  // 阶段 A 要跑就把旧的阶段文件与快照一律作废：阶段 A 没写出新文件时，阶段 B 必须红。
  // 只跑阶段 B 时两者都要留着——它就是上一次两阶段留下的交接状态。
  if (selected.some((candidate) => candidate.name === RESTART_PHASE_A)) {
    clearPhaseSnapshot();
    rmSync(handoffFile, { force: true });
  }

  answerServer = startAnswerServer((error) => {
    fail([
      `e2e: 本地应答服务无法监听 127.0.0.1:${ANSWER_SERVER_PORT}：${error.message}`,
    ]);
  });

  for (const spec of selected) {
    phase = {
      name: spec.name,
      startedAt: Date.now(),
      buffer: "",
      pendingLine: "",
      installed: false,
      firstTestOutputAt: undefined,
      shutdownMtimeAtStart: shutdownBaseline(spec.name),
    };
    const outcome = await runPhase(phase);
    phaseResults.push(outcome.result);
    if (!outcome.ok) {
      fail(outcome.diagnostic);
      return;
    }
    if (spec.name === RESTART_PHASE_A && selected.length > 1) {
      if (!existsSync(handoffFile)) {
        fail([
          `e2e: 阶段 ${RESTART_PHASE_A} 通过，但没有写出阶段文件 ${handoffFile}；阶段 ${RESTART_PHASE_B} 没有可读回的交接状态。`,
        ]);
        return;
      }
      snapshotTesterState();
      console.log(
        `e2e: 阶段 ${RESTART_PHASE_A} 的 profile 与数据目录已快照到 ${PHASE_SNAPSHOT_DIR}（阶段 ${RESTART_PHASE_B} 的 test:init 恢复它）`,
      );
    }
  }

  writeResult(true);
  answerServer.close();
  process.exit(0);
}

main().catch((error) => {
  fail([`e2e: 驱动脚本异常：${error.stack ?? error.message}`]);
});
