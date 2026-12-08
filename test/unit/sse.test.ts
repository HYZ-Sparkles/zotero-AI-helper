import { ReadableStream } from "node:stream/web";
import { afterEach, describe, expect, it } from "vitest";
import {
  DONE,
  abortableSSE,
  answerChunk,
  errorResponse,
  recordTransport,
  reasoningChunk,
  runAsk,
  sseData,
  slicedBytes,
  scriptedSSE,
} from "./harness";

const QUESTION = "什么是注意力机制？";

/** 先交付第一个事件，再在下一次读取时以流错误断开。 */
function brokenSSE(firstEvent: string, error: Error): Response {
  const encoder = new TextEncoder();
  let delivered = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!delivered) {
        delivered = true;
        controller.enqueue(encoder.encode(firstEvent));
        return;
      }
      controller.error(error);
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

const answerEvents = [
  sseData(answerChunk("注意力机制是")),
  sseData(answerChunk("一种加权求和方法。")),
  DONE,
].join("");

async function ask(responder: Parameters<typeof recordTransport>[0]) {
  const { transport, requests } = recordTransport(responder);
  const result = await runAsk({ transport, question: QUESTION });
  return { result, requests };
}

describe("S1-5 SSE 分帧", () => {
  it("单个事件被切成任意字节块仍能拼回完整回答", async () => {
    const { result } = await ask(() =>
      scriptedSSE(slicedBytes(answerEvents, 1)),
    );

    expect(result.answer.status).toBe("ok");
    expect(result.answer.content).toBe("注意力机制是一种加权求和方法。");
  });

  it("chunk 边界落在 UTF-8 多字节字符中间不会产生乱码", async () => {
    const text = [
      sseData(answerChunk("注意力机制是")),
      sseData(answerChunk("一种加权求和方法。")),
      sseData(answerChunk("多头注意力的“缩放”与「归一化」🙂")),
      DONE,
    ].join("");
    const { result } = await ask(() => scriptedSSE(slicedBytes(text, 3)));

    expect(result.answer.content).toBe(
      "注意力机制是一种加权求和方法。多头注意力的“缩放”与「归一化」🙂",
    );
  });

  it("CRLF 行尾与连续空行都能正确分帧", async () => {
    const crlf = [
      `data: ${JSON.stringify(answerChunk("第一段"))}\r\n\r\n`,
      "\r\n",
      `data: ${JSON.stringify(answerChunk("第二段"))}\r\n\r\n`,
      "data: [DONE]\r\n\r\n",
    ].join("");
    const { result } = await ask(() => scriptedSSE([crlf]));

    expect(result.answer.status).toBe("ok");
    expect(result.answer.content).toBe("第一段第二段");
  });

  it("冒号注释与 keep-alive 行被忽略，不产生空事件", async () => {
    const body = [
      ": keep-alive\n\n",
      `: 另一条注释\n`,
      sseData(answerChunk("正文一")),
      ": ping\n\n",
      sseData(answerChunk("正文二")),
      DONE,
    ].join("");
    const { result } = await ask(() => scriptedSSE([body]));

    expect(result.answer.status).toBe("ok");
    expect(result.answer.content).toBe("正文一正文二");
  });

  it("同一个事件的 JSON 分散在多行 data 里也能解析", async () => {
    const json = JSON.stringify(answerChunk("跨行 data 的回答"));
    const body = [
      `data: ${json.slice(0, 20)}\n`,
      `data: ${json.slice(20)}\n\n`,
      DONE,
    ].join("");
    const { result } = await ask(() => scriptedSSE([body]));

    expect(result.answer.status).toBe("ok");
    expect(result.answer.content).toBe("跨行 data 的回答");
  });

  it("DONE 之后的事件不再被消费", async () => {
    const { result } = await ask(() =>
      scriptedSSE([
        sseData(answerChunk("停止前的内容")),
        DONE,
        sseData(answerChunk("DONE 之后不应出现")),
      ]),
    );

    expect(result.answer.status).toBe("ok");
    expect(result.answer.content).toBe("停止前的内容");
  });
});

describe("S1-8 SSE 失败路径", () => {
  afterEach(() => {
    delete (globalThis as { Zotero?: unknown }).Zotero;
  });

  it("HTTP 200 但没有任何事件时按 stopped 落回并带摘要", async () => {
    const { result, requests } = await ask(() => scriptedSSE([]));

    expect(result.answer.status).toBe("stopped");
    expect(result.answer.errorText).toBe("响应为空");
    expect(result.answer.content).toBe("");
    expect(requests).toHaveLength(1);
  });

  it("没有可读 body 时按 stopped 落回并带摘要", async () => {
    const { result } = await ask(
      () => new Response(null, { status: 200 }) as Response,
    );

    expect(result.answer.status).toBe("stopped");
    expect(result.answer.errorText).toBe("响应为空");
  });

  it("流在事件之间断开时保留已收到的正文与思考过程，且不自动重试", async () => {
    const { result, requests } = await ask(() =>
      brokenSSE(
        [
          sseData(reasoningChunk({ reasoning_content: "先看摘要再看结论" })),
          sseData(answerChunk("半截回答")),
        ].join(""),
        new Error("socket closed"),
      ),
    );

    expect(result.answer.status).toBe("stopped");
    expect(result.answer.errorText).toBe("连接断开");
    expect(result.answer.content).toBe("半截回答");
    expect(result.answer.reasoning).toBe("先看摘要再看结论");
    expect(requests).toHaveLength(1);
  });

  it("data 不是合法 JSON 时按 stopped 落回，原文只进日志", async () => {
    const logged: string[] = [];
    (globalThis as { Zotero?: unknown }).Zotero = {
      debug: (message: string) => logged.push(message),
    };
    const { result, requests } = await ask(() =>
      scriptedSSE(["data: {不是 JSON\n\n", DONE]),
    );

    expect(result.answer.status).toBe("stopped");
    expect(result.answer.errorText).toBe("响应格式错误");
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(logged)).toContain("不是 JSON");
  });

  it("客户端停止时返回 stopped、保留已显示回答且不当作失败", async () => {
    const controller = new AbortController();
    const { transport, requests } = recordTransport(() =>
      abortableSSE([sseData(answerChunk("半截回答"))], controller.signal),
    );

    const result = await runAsk({
      transport,
      question: QUESTION,
      signal: controller.signal,
      onUpdate: (progress) => {
        if (progress.content) {
          controller.abort();
        }
      },
    });

    expect(result.answer.status).toBe("stopped");
    expect(result.answer.content).toBe("半截回答");
    expect(result.answer.errorText).toBeUndefined();
    expect(requests).toHaveLength(1);
  });

  it("非成功 HTTP 只把摘要给对话，提供商原文只进日志", async () => {
    const logged: string[] = [];
    (globalThis as { Zotero?: unknown }).Zotero = {
      debug: (message: string) => logged.push(message),
    };
    const { result, requests } = await ask(() =>
      errorResponse(400, "provider raw failure detail"),
    );

    expect(result.answer.status).toBe("stopped");
    expect(result.answer.errorText).toBe("服务端返回 400");
    expect(result.answer.errorText).not.toContain("provider raw");
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(logged)).toContain("provider raw failure detail");
  });
});
