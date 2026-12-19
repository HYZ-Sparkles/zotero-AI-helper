import { describe, expect, it } from "vitest";
import { CONTEXT_LIMIT_SUMMARY } from "../../src/modules/pipeline/errors";
import {
  answerChunk,
  abortableSSE,
  errorResponse,
  emptyConversation,
  reasoningChunk,
  slicedBytes,
  usageOnlyChunk,
  DONE,
  defaultModel,
  defaultProfile,
  recordTransport,
  runAsk,
  scriptedSSE,
  sseData,
} from "./harness";

function answered(content: string) {
  return () => scriptedSSE([sseData(answerChunk(content)), DONE]);
}

describe("S1-1 通用提问的请求装配", () => {
  it("发送核心字段、固定指令与文献标题/摘要", async () => {
    const recorded = recordTransport(
      answered("注意力机制是一种加权求和方法。"),
    );
    const { answer } = await runAsk({
      transport: recorded.transport,
      question: "什么是注意力机制？",
    });

    const [request] = recorded.requests;
    expect(request.url).toBe("https://example.test/v1/chat/completions");
    expect(request.body.model).toBe("test-model");
    expect(request.body.stream).toBe(true);
    expect(request.body.stream_options).toEqual({ include_usage: true });

    const [system, ...rest] = request.body.messages;
    expect(system.role).toBe("system");
    expect(system.content).toContain("注意力机制综述");
    expect(system.content).toContain(
      "本文综述了注意力机制在自然语言处理中的研究进展。",
    );
    expect(system.content).not.toContain("注意力机制最早由机器翻译任务引入");
    expect(rest).toEqual([{ role: "user", content: "什么是注意力机制？" }]);

    expect(answer.status).toBe("ok");
    expect(answer.content).toBe("注意力机制是一种加权求和方法。");
  });

  it("参数按 公共 JSON → 模型生成参数 → 思考强度 → 核心字段 浅合并", async () => {
    const profile = {
      ...defaultProfile,
      extraParams: {
        temperature: 0.7,
        extra_flag: true,
        reasoning_effort: "low",
      },
    };
    const model = {
      ...defaultModel,
      generationParams: { temperature: 0.1, max_tokens: 512, top_p: 0.5 },
      reasoningEffort: "medium",
    };

    const recorded = recordTransport(answered("好的。"));
    await runAsk({ transport: recorded.transport, profile, model });

    const body = recorded.requests[0].body;
    expect(body.temperature).toBe(0.1);
    expect(body.reasoning_effort).toBe("medium");
    expect(body.extra_flag).toBe(true);
    expect(body.max_tokens).toBe(512);
    expect(body.top_p).toBe(0.5);
  });

  it("未设置思考强度时不发送 reasoning_effort，选中档位原样发送", async () => {
    const unset = recordTransport(answered("好的。"));
    await runAsk({ transport: unset.transport });
    expect("reasoning_effort" in unset.requests[0].body).toBe(false);

    const selected = recordTransport(answered("好的。"));
    await runAsk({
      transport: selected.transport,
      model: { ...defaultModel, reasoningEffort: "high" },
    });
    expect(selected.requests[0].body.reasoning_effort).toBe("high");
  });

  it("核心字段最后写入且不可被配置覆盖", async () => {
    const profile = {
      ...defaultProfile,
      extraParams: {
        model: "hacked-model",
        stream: false,
        stream_options: { include_usage: false },
        messages: [],
      },
    };
    const model = {
      ...defaultModel,
      reasoningEffort: "medium",
    };

    const recorded = recordTransport(answered("好的。"));
    await runAsk({ transport: recorded.transport, profile, model });

    const body = recorded.requests[0].body;
    expect(body.model).toBe("test-model");
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(body.messages[0].role).toBe("system");
    expect(body.messages).toHaveLength(2);
  });

  it("空的额外参数与未设置的思考强度完全不发送", async () => {
    const recorded = recordTransport(answered("好的。"));
    await runAsk({ transport: recorded.transport });

    const body = recorded.requests[0].body;
    expect(Object.keys(body).sort()).toEqual([
      "messages",
      "model",
      "stream",
      "stream_options",
    ]);
  });
});

describe("S1-5 / 1-6 / 1-7 流式回答", () => {
  it("断块、UTF-8 边界、思考过程字段锁定与 usage-only 尾 chunk", async () => {
    const sseText = [
      sseData(reasoningChunk({ reasoning_content: "先读题。" })),
      sseData(
        reasoningChunk({
          reasoning_content: "再作答。",
          reasoning: "不应出现",
        }),
      ),
      sseData(reasoningChunk({ content: "注意力" })),
      sseData(reasoningChunk({ content: "是加权求和。" })),
      sseData(
        usageOnlyChunk({
          prompt_tokens: 120,
          completion_tokens: 30,
          total_tokens: 150,
        }),
      ),
      sseData(
        usageOnlyChunk({
          prompt_tokens: 120,
          completion_tokens: 42,
          total_tokens: 162,
          prompt_tokens_details: { cached_tokens: 100 },
        }),
      ),
      DONE,
    ].join("");

    const recorded = recordTransport(() =>
      scriptedSSE(slicedBytes(sseText, 7)),
    );
    const { answer } = await runAsk({ transport: recorded.transport });

    expect(answer.status).toBe("ok");
    expect(answer.content).toBe("注意力是加权求和。");
    expect(answer.reasoning).toBe("先读题。再作答。");
    expect(answer.usage).toEqual({
      prompt: 120,
      completion: 42,
      total: 162,
      cached: 100,
      contextWindow: 128000,
    });
  });

  it("多轮普通历史按顺序回放，思考过程不回放", async () => {
    const first = recordTransport(() =>
      scriptedSSE([
        sseData(reasoningChunk({ reasoning_content: "内部推理。" })),
        sseData(answerChunk("回答一")),
        DONE,
      ]),
    );
    const round1 = await runAsk({
      transport: first.transport,
      question: "问题一",
    });

    const second = recordTransport(() =>
      scriptedSSE([sseData(answerChunk("回答二")), DONE]),
    );
    await runAsk({
      transport: second.transport,
      conversation: round1.conversation,
      question: "问题二",
    });

    const messages = second.requests[0].body.messages;
    expect(messages.map((message: any) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
    expect(messages[1].content).toBe("问题一");
    expect(messages[2].content).toBe("回答一");
    expect(messages[3].content).toBe("问题二");
    expect(JSON.stringify(messages)).not.toContain("内部推理");
  });
});

describe("S1-8 停止与没说完的一轮", () => {
  it("停止保留半截回答并标记已停止，不是失败", async () => {
    const controller = new AbortController();
    const recorded = recordTransport((_url, init) =>
      abortableSSE(
        [sseData(answerChunk("半截回")), sseData(answerChunk("答"))],
        init.signal as AbortSignal,
      ),
    );
    const { answer } = await runAsk({
      transport: recorded.transport,
      signal: controller.signal,
      onUpdate: (progress) => {
        if (progress.content === "半截回答") {
          controller.abort();
        }
      },
    });

    expect(answer.status).toBe("stopped");
    expect(answer.content).toBe("半截回答");
    expect(answer.errorText).toBeUndefined();
  });

  it("HTTP 错误按 stopped 落回且不自动重试，回放发正文而不是摘要", async () => {
    const recorded = recordTransport(() =>
      errorResponse(400, "This model's maximum context length is 8192 tokens"),
    );
    const first = await runAsk({ transport: recorded.transport });
    expect(first.answer.status).toBe("stopped");
    expect(first.answer.errorText).toBe(CONTEXT_LIMIT_SUMMARY);
    expect(first.answer.content).toBe("");
    expect(recorded.requests).toHaveLength(1);

    const second = recordTransport(() =>
      scriptedSSE([sseData(answerChunk("新回答")), DONE]),
    );
    await runAsk({
      transport: second.transport,
      conversation: first.conversation,
      question: "再问一次",
    });
    const messages = second.requests[0].body.messages;
    expect(messages[2]).toEqual({ role: "assistant", content: "" });
    expect(JSON.stringify(messages)).not.toContain(CONTEXT_LIMIT_SUMMARY);
  });

  it("请求头携带测试密钥，且失败摘要里密钥不出现", async () => {
    const recorded = recordTransport(() =>
      errorResponse(401, "invalid key sk-seam1-test-key"),
    );
    const { answer } = await runAsk({ transport: recorded.transport });

    const [request] = recorded.requests;
    expect((request.init.headers as Record<string, string>).Authorization).toBe(
      "Bearer sk-seam1-test-key",
    );
    expect(answer.status).toBe("stopped");
    expect(answer.errorText).toBe("密钥无效或无权限");
    expect(JSON.stringify(answer)).not.toContain("sk-seam1-test-key");
  });
});

describe("S1-1 / 1-2 携带全文的 system 组成", () => {
  it("携带全文时 system 含全文并省略摘要", async () => {
    const recorded = recordTransport(answered("好的。"));
    await runAsk({
      transport: recorded.transport,
      conversation: emptyConversation({ carryFullText: true }),
    });

    const system = recorded.requests[0].body.messages[0].content as string;
    expect(system).toContain("注意力机制最早由机器翻译任务引入");
    expect(system).toContain("随后扩展到视觉任务");
    expect(system).not.toContain(
      "本文综述了注意力机制在自然语言处理中的研究进展。",
    );
  });
});
