#!/usr/bin/env node
// MOZ_HEADLESS 让 Zotero 保留窗口对象但不绘制；Windows CI 下跳过 scaffold 的 Linux Xvfb 准备。
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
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
  chainAnswerText,
  imeAnswerText,
  selectionAnswerChunks,
} from "./answerServerFixtures.mjs";
import { ANSWER_SERVER_PORT } from "./answerServerPort.mjs";

const COMPLETION_MARK = "Test run completed";
const COMPLETION_COUNTS =
  /Test run completed - (\d+) passed(?:, (\d+) failed)?/;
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

/** 把回放的 assistant 消息原样当正文返回，用例据此断言半截内容真的发回来了。 */
function writeReplay(response, assistantMessages) {
  response.write(sseAnswerChunk(JSON.stringify(assistantMessages)));
  response.write("data: [DONE]\n\n");
  response.end();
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
            () => {
              writeLive(response, "data: [DONE]\n\n");
              writeLive(response, null);
            },
            CHAIN_SLOW_CHUNK_DELAY_MS * (CHAIN_SLOW_CHUNKS.length + 1),
          );
          return;
        }
        setTimeout(() => {
          writeLive(response, sseAnswerChunk(chainAnswerText(chainFacts)));
          writeLive(response, "data: [DONE]\n\n");
          writeLive(response, null);
        }, 200);
        return;
      }
      // 输入法用例只要「本路由收到第几次请求」，与 `/chain/` 的计数互不影响。
      if (request.url.includes(IME_ROUTE_PREFIX)) {
        imeRequests += 1;
        const requests = imeRequests;
        console.log(`e2e: /ime/ 第 ${requests} 次请求`);
        setTimeout(() => {
          writeLive(response, sseAnswerChunk(imeAnswerText(requests)));
          writeLive(response, "data: [DONE]\n\n");
          writeLive(response, null);
        }, IME_ANSWER_DELAY_MS);
        return;
      }
      // 划选全链路：第一块只报序号，第二块是标记句分派的回答；慢流留出再次划选的窗口。
      if (request.url.includes(SELECTION_ROUTE_PREFIX)) {
        selectionRequests += 1;
        const requests = selectionRequests;
        console.log(`e2e: /selection/ 第 ${requests} 次请求`);
        const chunks = selectionAnswerChunks(requests, answerFor(parsed));
        chunks.forEach((content, index) => {
          setTimeout(
            () => writeLive(response, sseAnswerChunk(content)),
            SELECTION_CHUNK_DELAY_MS * (index + 1),
          );
        });
        setTimeout(
          () => {
            writeLive(response, "data: [DONE]\n\n");
            writeLive(response, null);
          },
          SELECTION_CHUNK_DELAY_MS * (chunks.length + 1),
        );
        return;
      }
      if (request.url.includes("/broken/")) {
        logBrokenRequest(parsed);
        const replayed = replayedAssistantMessages(parsed);
        if (replayed.length) {
          writeReplay(response, replayed);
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
        setTimeout(() => {
          response.write(sseAnswerChunk(answerFor(parsed)));
          response.write("data: [DONE]\n\n");
          response.end();
        }, REASONING_ANSWER_DELAY_MS);
        return;
      }
      // 先挂 400ms，让「提问先上屏」与「回答到齐」在 DOM 上分得开。
      setTimeout(() => {
        response.write(sseAnswerChunk(answerFor(parsed)));
        response.write("data: [DONE]\n\n");
        response.end();
      }, 400);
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

const answerServer = startAnswerServer((error) => {
  fail([
    `e2e: 本地应答服务无法监听 127.0.0.1:${ANSWER_SERVER_PORT}：${error.message}`,
  ]);
});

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

function testCounts() {
  const match = buffer.match(COMPLETION_COUNTS);
  return {
    passed: match ? Number(match[1]) : 0,
    failedCount: match?.[2] ? Number(match[2]) : 0,
  };
}

function failedLines() {
  return buffer
    .split("\n")
    .map((line) => line.trimStart())
    .filter((line) => line.startsWith("✖"));
}

// 写不进去只打日志：结果文件是给人/agent 看的，不该改掉测试本身的退出码。
function writeResult(ok) {
  const { passed } = testCounts();
  const result = {
    ok,
    passed,
    failed: failedLines(),
    elapsedMs: elapsedMs(),
    firstTestOutputMs: firstTestOutputAt ?? null,
    finishedAt: new Date().toISOString(),
  };
  try {
    mkdirSync(dirname(RESULT_FILE), { recursive: true });
    writeFileSync(RESULT_FILE, `${JSON.stringify(result, null, 2)}\n`);
    const seconds = (result.elapsedMs / 1000).toFixed(1);
    console.log(
      `e2e: 结果写入 .e2e/last-run.json（${passed} passed, ${seconds} 秒）`,
    );
  } catch (error) {
    console.log(`e2e: 写 .e2e/last-run.json 失败：${error.message}`);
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
  writeResult(false);
  killTree();
  answerServer.close();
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
    writeResult(testCounts().failedCount === 0);
    answerServer.close();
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
