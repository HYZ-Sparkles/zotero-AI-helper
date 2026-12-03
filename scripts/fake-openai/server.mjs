#!/usr/bin/env node
// Seam 2 用本地假 OpenAI 兼容服务。只监听回环地址，不访问外网。
// 用法：node scripts/fake-openai/server.mjs [--port 8787]
import { createServer } from "node:http";
import { mkdir, appendFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const PORT = Number(argValue("--port") ?? process.env.SEAM2_PORT ?? 8787);
const HOST = "127.0.0.1";
const LOG_DIR = join(process.cwd(), ".seam2", "logs");
const LOG_FILE = join(LOG_DIR, "requests.jsonl");

// 与 docs/agents/seam2-runbook.md 的测试材料一致：把标记句放进首条提问、
// 第 2 页正文与划选文本，回答里回显命中的标记即可证明实际发送了什么。
const SENTINELS = {
  prompt: "SEAM2-PING-7Q",
  fullText: "SEAM2-FULLTEXT-7Q",
  selection: "SEAM2-SELECTION-7Q",
};

const TRIGGERS = {
  http400: "SEAM2-TRIGGER-HTTP400",
  slow: "SEAM2-TRIGGER-SLOW",
};

// 连接测试的提示语固定，只能靠模型名制造可控失败。
const FAIL_MODEL = "seam2-fail";

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function redact(text) {
  return String(text).replace(/\b(sk|oskv)[-_][A-Za-z0-9_\-.:]{6,}/g, "***");
}

async function log(record) {
  await mkdir(LOG_DIR, { recursive: true });
  await appendFile(LOG_FILE, `${JSON.stringify(record)}\n`, "utf8");
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      try {
        resolve(text ? JSON.parse(text) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function messageTexts(body) {
  return (body.messages ?? [])
    .map((message) =>
      typeof message.content === "string"
        ? message.content
        : (message.content ?? [])
            .map((part) =>
              part.type === "text" ? part.text : `[${part.type}]`,
            )
            .join("\n"),
    )
    .join("\n");
}

function buildAnswer(body) {
  const text = messageTexts(body);
  const hits = [];
  if (text.includes(SENTINELS.prompt)) hits.push("提问标记");
  if (text.includes(SENTINELS.fullText)) hits.push("全文第 2 页标记");
  if (text.includes(SENTINELS.selection)) hits.push("选段标记");
  if (!hits.length) {
    return "这是本地假服务的通用回答，未命中任何测试标记。";
  }
  return [
    `命中的材料标记：${hits.join("、")}。`,
    "如果只应看到其中一部分，说明上下文装配与预期不一致。",
  ].join("\n");
}

function openAIChunk(delta, extra = {}) {
  return {
    id: "chatcmpl-seam2",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: "seam2-echo",
    choices: [{ index: 0, delta, finish_reason: null }],
    ...extra,
  };
}

function writeSSE(res, payload) {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

async function streamAnswer(res, body) {
  const answer = buildAnswer(body);

  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  res.write(": keep-alive\n\n");

  writeSSE(res, openAIChunk({ reasoning_content: "正在读取随附材料。" }));
  writeSSE(res, openAIChunk({ reasoning: "不应重复出现" }));
  await sleep(80);

  const slow = messageTexts(body).includes(TRIGGERS.slow);
  for (const piece of answer.split("")) {
    writeSSE(res, openAIChunk({ content: piece }));
    await sleep(slow ? 260 : 12);
  }

  writeSSE(res, {
    ...openAIChunk({}, { choices: [] }),
    usage: {
      prompt_tokens: 1200,
      completion_tokens: answer.length,
      total_tokens: 1200 + answer.length,
      prompt_tokens_details: { cached_tokens: 1024 },
    },
  });
  res.write("data: [DONE]\n\n");
  res.end();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  const authorization = redact(req.headers.authorization ?? "");

  if (req.method === "GET" && url.pathname === "/v1/models") {
    await log({ ts: Date.now(), path: url.pathname, authorization });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        object: "list",
        data: [
          {
            id: "seam2-echo",
            object: "model",
            owned_by: "local",
            display_name: "Seam2 Echo",
            context_window: 8192,
            modalities: { input: ["text", "image"] },
            reasoning: true,
            reasoning_levels: ["low", "medium", "high"],
          },
          {
            id: "seam2-text-only",
            object: "model",
            owned_by: "local",
            context_window: 4096,
          },
        ],
      }),
    );
    return;
  }

  if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
    let body;
    try {
      body = await readBody(req);
    } catch {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "invalid JSON body" } }));
      return;
    }
    const text = messageTexts(body);
    await log({
      ts: Date.now(),
      path: url.pathname,
      authorization,
      model: body.model,
      stream: body.stream === true,
      hits: {
        prompt: text.includes(SENTINELS.prompt),
        fullText: text.includes(SENTINELS.fullText),
        selection: text.includes(SENTINELS.selection),
        http400: text.includes(TRIGGERS.http400),
        slow: text.includes(TRIGGERS.slow),
      },
      body,
    });

    if (text.includes(TRIGGERS.http400)) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: { message: "invalid_request_error: simulated failure" },
        }),
      );
      return;
    }

    if (body.model === FAIL_MODEL) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          error: { message: "invalid_request_error: model not available" },
        }),
      );
      return;
    }

    if (body.stream === true) {
      await streamAnswer(res, body);
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "chatcmpl-seam2",
        object: "chat.completion",
        model: body.model ?? "seam2-echo",
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: buildAnswer(body),
              reasoning_content: "非流式思考，应被丢弃。",
            },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: 20,
          completion_tokens: 10,
          total_tokens: 30,
        },
      }),
    );
    return;
  }

  res.writeHead(404, { "content-type": "application/json" });
  res.end(JSON.stringify({ error: { message: "not found" } }));
});

server.listen(PORT, HOST, () => {
  console.log(`fake-openai listening on http://${HOST}:${PORT}`);
  console.log(`request log: ${join(dirname(LOG_FILE), "requests.jsonl")}`);
});
