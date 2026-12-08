import { describe, expect, it } from "vitest";
import {
  normalizeAiTitle,
  requestTitle,
  TITLE_ANSWER_LIMIT,
} from "../../src/modules/pipeline/title";
import { applyAiTitle, rename } from "../../src/modules/conversation/service";
import type {
  Conversation,
  ConversationDocument,
  Turn,
} from "../../src/modules/conversation/schema";
import { emptyConversationDocument } from "../../src/modules/conversation/store";
import type { Model, Profile } from "../../src/modules/profiles/schema";
import {
  abortableSSE,
  answerChunk,
  DONE,
  defaultAttachment,
  defaultModel,
  defaultProfile,
  emptyConversation,
  errorResponse,
  reasoningChunk,
  recordTransport,
  runAsk,
  scriptedSSE,
  sseData,
  usageOnlyChunk,
} from "./harness";

const TEST_KEY = "sk-live-{{SECRET_e74f21c9}}";

function nonStreamingResponse(message: Record<string, unknown>): Response {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-title",
      object: "chat.completion",
      model: "test-model",
      choices: [{ index: 0, message: { role: "assistant", ...message } }],
      usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

describe("S1-10 AI 标题请求", () => {
  it("输入只有首条提问与回答前 1000 字，并要求标题不超过 10 字", async () => {
    const recorded = recordTransport(() =>
      nonStreamingResponse({ content: "注意力机制入门" }),
    );
    const answerHead = "答".repeat(TITLE_ANSWER_LIMIT);
    const profile: Profile = defaultProfile;
    const model: Model = {
      ...defaultModel,
      generationParams: { temperature: 0.3 },
      reasoningParams: { reasoning_effort: "medium" },
    };

    const outcome = await requestTitle({
      profile,
      model,
      apiKey: TEST_KEY,
      question: "什么是注意力机制？",
      answer: `${answerHead}这句话超出前一千字。`,
      transport: recorded.transport,
    });

    expect(outcome).toEqual({ status: "ok", content: "注意力机制入门" });
    const [request] = recorded.requests;
    expect(request.url).toBe("https://example.test/v1/chat/completions");
    expect(request.body.stream).toBe(false);
    expect(request.body.stream_options).toBeUndefined();
    expect(request.body.max_tokens).toBeUndefined();
    expect(request.body.temperature).toBe(0.3);
    expect(request.body.reasoning_effort).toBe("medium");
    expect(request.body.model).toBe("test-model");

    const messages = request.body.messages;
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("user");
    const prompt = messages[0].content;
    expect(typeof prompt).toBe("string");
    expect(prompt).toContain("什么是注意力机制？");
    expect(prompt).toContain(answerHead);
    expect(prompt).not.toContain("这句话超出前一千字");
    expect(prompt).toContain("10 个字");
  });
});

const STREAM_USAGE = {
  prompt_tokens: 120,
  completion_tokens: 8,
  total_tokens: 128,
};

/** 流式请求走脚本化 SSE，非流式标题请求返回固定标题。 */
function askThenTitle(title: string) {
  return recordTransport((_url, init) => {
    const body = JSON.parse(String(init.body));
    if (body.stream === false) {
      return nonStreamingResponse({
        content: title,
        reasoning_content: "标题请求的思考过程应被丢弃",
      });
    }
    return scriptedSSE([
      sseData(reasoningChunk({ reasoning_content: "回答的思考过程" })),
      sseData(answerChunk("注意力机制是一种加权求和。")),
      sseData(usageOnlyChunk(STREAM_USAGE)),
      DONE,
    ]);
  });
}

describe("S1-10 首轮正常完成后的一次性标题请求", () => {
  it("只发一次且只带首条提问与回答前 1000 字，不进入历史、不更新用量", async () => {
    const recorded = askThenTitle("注意力机制入门");

    const result = await runAsk({
      transport: recorded.transport,
      question: "什么是注意力机制？",
      material: {
        selection: { text: "划选标记 S1", pageNumbers: [2] },
        imageHashes: ["hash-1"],
        carryFullText: true,
      },
      images: [{ hash: "hash-1", dataURL: "data:image/png;base64,AAAA" }],
      pageTexts: { 2: "第 2 页正文" },
    });

    expect(recorded.requests).toHaveLength(2);
    expect(result.titleTask).not.toBeNull();
    await expect(result.titleTask).resolves.toBe("注意力机制入门");

    const [chat, title] = recorded.requests;
    expect(chat.body.stream).toBe(true);
    expect(title.body.stream).toBe(false);
    expect(title.body.stream_options).toBeUndefined();
    expect(title.body.max_tokens).toBeUndefined();

    const titleText = JSON.stringify(title.body);
    expect(title.body.messages).toHaveLength(1);
    expect(title.body.messages[0].role).toBe("user");
    expect(title.body.messages[0].content).toContain("什么是注意力机制？");
    expect(title.body.messages[0].content).toContain(
      "注意力机制是一种加权求和。",
    );
    for (const excluded of [
      defaultAttachment.title,
      defaultAttachment.abstract,
      defaultAttachment.fullText,
      "划选标记 S1",
      "第 2 页正文",
      "image_url",
      "你是文献阅读助手",
      "回答的思考过程",
    ]) {
      expect(titleText).not.toContain(excluded);
    }

    expect(result.answer.usage).toEqual({
      prompt: 120,
      completion: 8,
      total: 128,
      contextWindow: 128000,
    });
    expect(result.conversation.turns).toHaveLength(2);
    expect(result.conversation.title).toBe("什么是注意力机制？");
    expect(result.conversation.titleSource).toBe("temp");
  });

  it("停止或断开时不发起标题请求", async () => {
    const controller = new AbortController();
    const stopped = recordTransport((_url, init) =>
      abortableSSE(
        [sseData(answerChunk("半截回答"))],
        init.signal as AbortSignal,
      ),
    );
    const stoppedResult = await runAsk({
      transport: stopped.transport,
      signal: controller.signal,
      onUpdate: (progress) => {
        if (progress.content === "半截回答") {
          controller.abort();
        }
      },
    });
    expect(stoppedResult.answer.status).toBe("stopped");
    expect(stoppedResult.titleTask).toBeNull();
    expect(stopped.requests).toHaveLength(1);

    const failed = recordTransport(() => errorResponse(400, "bad request"));
    const failedResult = await runAsk({ transport: failed.transport });
    expect(failedResult.answer.status).toBe("stopped");
    expect(failedResult.answer.errorText).toBe("服务端返回 400");
    expect(failedResult.titleTask).toBeNull();
    expect(failed.requests).toHaveLength(1);
  });

  it("只有首轮完成才生成，追问不再发起标题请求", async () => {
    const recorded = recordTransport(() =>
      scriptedSSE([sseData(answerChunk("追问的回答")), DONE]),
    );
    const turns: Turn[] = [
      {
        kind: "question",
        id: "question-1",
        text: "什么是注意力机制？",
        createdAt: 1,
        material: { imageHashes: [], carryFullText: false },
        profileId: defaultProfile.id,
        modelId: defaultModel.id,
      },
      {
        kind: "answer",
        id: "answer-1",
        content: "注意力机制是一种加权求和。",
        status: "ok",
      },
    ];

    const result = await runAsk({
      transport: recorded.transport,
      question: "再举个例子",
      conversation: emptyConversation({ turns }),
    });

    expect(result.answer.status).toBe("ok");
    expect(result.titleTask).toBeNull();
    expect(recorded.requests).toHaveLength(1);
  });
});

function documentWith(conversation: Conversation): ConversationDocument {
  return {
    ...emptyConversationDocument(1),
    activeConversationId: conversation.id,
    conversations: [conversation],
  };
}

describe("S1-10 AI 标题落地", () => {
  it("接受后写入标题并把来源标记为 ai", () => {
    const result = applyAiTitle({
      document: documentWith(emptyConversation()),
      conversationId: "conversation-1",
      content: "注意力机制入门",
      now: () => 1_700_000_900_000,
    });

    expect(result?.conversation.title).toBe("注意力机制入门");
    expect(result?.conversation.titleSource).toBe("ai");
    expect(result?.conversation.updatedAt).toBe(1_700_000_900_000);
    expect(result?.document.conversations[0].title).toBe("注意力机制入门");
    expect(result?.document.conversations[0].titleSource).toBe("ai");
  });

  it("标题请求在途时手动改名，晚到的 AI 标题被丢弃", async () => {
    const pending: { release?: () => void } = {};
    const recorded = recordTransport((_url, init) => {
      const body = JSON.parse(String(init.body));
      if (body.stream === false) {
        return new Promise<Response>((resolve) => {
          pending.release = () =>
            resolve(nonStreamingResponse({ content: "注意力机制入门" }));
        });
      }
      return scriptedSSE([
        sseData(answerChunk("注意力机制是加权求和。")),
        DONE,
      ]);
    });

    const result = await runAsk({ transport: recorded.transport });
    const renamed = rename({
      document: documentWith(result.conversation),
      conversationId: result.conversation.id,
      title: "我的标题",
      now: () => 1_700_001_000_000,
    });

    pending.release?.();
    await expect(result.titleTask).resolves.toBe("注意力机制入门");

    expect(
      applyAiTitle({
        document: renamed,
        conversationId: result.conversation.id,
        content: "注意力机制入门",
        now: () => 1_700_001_100_000,
      }),
    ).toBeNull();
    expect(renamed.conversations[0].title).toBe("我的标题");
    expect(renamed.conversations[0].titleSource).toBe("manual");
  });

  it("空正文不接受，临时标题不变", () => {
    const document = documentWith(emptyConversation());
    for (const content of ["", "   ", "\n\n", "“”"]) {
      expect(
        applyAiTitle({
          document,
          conversationId: document.conversations[0].id,
          content,
        }),
      ).toBeNull();
    }
    expect(document.conversations[0].titleSource).toBe("temp");
  });

  it("来源为 ai 的对话可以重新生成标题", () => {
    const conversation = emptyConversation({
      title: "旧标题",
      titleSource: "ai",
    });

    const result = applyAiTitle({
      document: documentWith(conversation),
      conversationId: conversation.id,
      content: "新标题",
    });

    expect(result?.conversation.title).toBe("新标题");
    expect(result?.conversation.titleSource).toBe("ai");
  });

  it("标题只留首行原始文字，超过 10 字截断", () => {
    expect(normalizeAiTitle("“注意力机制入门。”")).toBe("注意力机制入门");
    expect(normalizeAiTitle("标题：注意力机制入门\n解释：这是一段对话")).toBe(
      "注意力机制入门",
    );
    expect(normalizeAiTitle("注意力机制在自然语言处理中的应用综述")).toBe(
      "注意力机制在自然语言",
    );
  });
});

describe("S1-10 标题请求失败、超时与空正文", () => {
  it("标题请求失败时保留临时标题且不重试", async () => {
    const recorded = recordTransport((_url, init) => {
      const body = JSON.parse(String(init.body));
      if (body.stream === false) {
        return errorResponse(500, "overloaded");
      }
      return scriptedSSE([
        sseData(answerChunk("注意力机制是加权求和。")),
        DONE,
      ]);
    });

    const result = await runAsk({
      transport: recorded.transport,
      question: "什么是注意力机制？",
    });

    await expect(result.titleTask).resolves.toBeNull();
    expect(recorded.requests).toHaveLength(2);
    expect(result.conversation.title).toBe("什么是注意力机制？");
    expect(result.conversation.titleSource).toBe("temp");
  });

  it("标题请求超时与空正文都归为失败，不向对话写入任何内容", async () => {
    const inFlight = recordTransport((_url, init) => {
      const signal = init.signal as AbortSignal;
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => reject(new DOMException("aborted", "AbortError")),
          { once: true },
        );
      });
    });
    expect(
      await requestTitle({
        profile: defaultProfile,
        model: defaultModel,
        apiKey: TEST_KEY,
        question: "什么是注意力机制？",
        answer: "注意力机制是加权求和。",
        transport: inFlight.transport,
        timeoutMs: 10,
      }),
    ).toEqual({ status: "error", errorText: "请求已取消" });

    const empty = recordTransport(() =>
      nonStreamingResponse({ content: "  " }),
    );
    expect(
      await requestTitle({
        profile: defaultProfile,
        model: defaultModel,
        apiKey: TEST_KEY,
        question: "什么是注意力机制？",
        answer: "注意力机制是加权求和。",
        transport: empty.transport,
      }),
    ).toEqual({ status: "error", errorText: "响应为空" });
  });
});
