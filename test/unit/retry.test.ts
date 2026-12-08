import { describe, expect, it } from "vitest";
import {
  applyAiTitle,
  removeLastTurn,
  rename,
} from "../../src/modules/conversation/service";
import type {
  AnswerTurn,
  Conversation,
  ConversationDocument,
  ImageEntry,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import { emptyConversationDocument } from "../../src/modules/conversation/store";
import { parseSlashCommand } from "../../src/modules/conversation/attachmentConversations";
import { CONTEXT_LIMIT_SUMMARY } from "../../src/modules/pipeline/errors";
import type { ChatMessage } from "../../src/modules/pipeline/requestBuilder";
import { normalizeAiTitle } from "../../src/modules/pipeline/title";
import {
  abortableSSE,
  answerChunk,
  defaultModel,
  defaultProfile,
  DONE,
  emptyConversation,
  errorResponse,
  recordTransport,
  runAsk,
  scriptedSSE,
  sseData,
} from "./harness";

const NOW = 1_700_000_900_000;

function question(
  text: string,
  overrides: Partial<QuestionTurn["material"]> = {},
): QuestionTurn {
  return {
    kind: "question",
    id: `question-${text}`,
    text,
    createdAt: 1,
    material: { imageHashes: [], carryFullText: false, ...overrides },
    profileId: defaultProfile.id,
    modelId: defaultModel.id,
  };
}

function answer(
  content: string,
  status: AnswerTurn["status"] = "ok",
  extra: { errorText?: string } = {},
): AnswerTurn {
  return {
    kind: "answer",
    id: `answer-${content || status}`,
    content,
    status,
    ...(extra.errorText ? { errorText: extra.errorText } : {}),
  };
}

function textOf(message: ChatMessage): string {
  if (typeof message.content === "string") {
    return message.content;
  }
  return message.content
    .filter((part) => part.type === "text")
    .map((part) => (part as { type: "text"; text: string }).text)
    .join("");
}

function nonStreamingResponse(content: string): Response {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-title",
      object: "chat.completion",
      model: "test-model",
      choices: [{ index: 0, message: { role: "assistant", content } }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

/** 流式提问走脚本化 SSE，非流式标题请求单独应答。 */
function routedTransport(title: string) {
  return recordTransport((_url, init) => {
    const body = JSON.parse(String(init.body)) as { stream?: boolean };
    return body.stream === false
      ? nonStreamingResponse(title)
      : scriptedSSE([sseData(answerChunk("新回答")), DONE]);
  });
}

function documentOf(conversation: Conversation): ConversationDocument {
  return {
    ...emptyConversationDocument(1),
    activeConversationId: conversation.id,
    conversations: [conversation],
  };
}

describe("S2-3.3 /retry 快捷命令", () => {
  it("识别 /retry 与 /retry 后带的其他文字，快捷命令本身不是提问", () => {
    expect(parseSlashCommand("/retry")).toEqual({ kind: "retry" });
    expect(parseSlashCommand("  /retry  ")).toEqual({ kind: "retry" });
    expect(parseSlashCommand("/retry again")).toEqual({ kind: "retry" });
    expect(parseSlashCommand("/retryx")).toEqual({
      kind: "unknown",
      command: "/retryx",
    });
  });
});

describe("S2-3.3 撤回最后一轮", () => {
  it("正常的一轮被原子撤回，提问文字、选中文字与图片回到输入区", () => {
    const first = question("第一问");
    const second = question("第二问", {
      selection: { text: "选中文字二", pageNumbers: [3, 4] },
      imageHashes: ["hash-a", "hash-b"],
    });
    const conversation = emptyConversation({
      turns: [first, answer("第一答"), second, answer("第二答")],
    });

    const result = removeLastTurn({
      document: documentOf(conversation),
      conversation,
      now: () => NOW,
    });

    expect(result.draft, "没有可回填的提问").not.toBeNull();
    expect(result.conversation.turns).toEqual([first, answer("第一答")]);
    expect(result.conversation.updatedAt).toBe(NOW);
    expect(result.draft).toEqual({
      text: "第二问",
      selection: { text: "选中文字二", pageNumbers: [3, 4] },
      imageHashes: ["hash-a", "hash-b"],
    });
    expect(conversation.turns).toHaveLength(4);
  });

  it("停止的半截回答与断开的一轮同样可撤回", () => {
    const stopped = emptyConversation({
      turns: [
        question("慢问题"),
        answer("半截回", "stopped"),
        question("断开问题"),
        answer("", "stopped", { errorText: "连接断开" }),
      ],
    });

    const first = removeLastTurn({
      document: documentOf(stopped),
      conversation: stopped,
      now: () => NOW,
    });
    expect(first.draft, "没有可回填的提问").not.toBeNull();
    expect(first.conversation.turns.map((turn) => turn.kind)).toEqual([
      "question",
      "answer",
    ]);

    const again = removeLastTurn({
      document: documentOf(first.conversation),
      conversation: first.conversation,
      now: () => NOW,
    });
    expect(again.conversation.turns).toEqual([]);
    expect(again.draft?.text).toBe("慢问题");
  });

  it("没有可撤回的一轮时安全返回，对话原样不动", () => {
    const conversation = emptyConversation();

    const result = removeLastTurn({
      document: documentOf(conversation),
      conversation,
      now: () => NOW,
    });

    expect(result.conversation).toBe(conversation);
    expect(result.draft).toBeNull();
  });

  it("只有提问没有回答的残缺轮次不撤回", () => {
    const conversation = emptyConversation({
      turns: [question("第一问"), answer("第一答"), question("半截")],
    });

    const result = removeLastTurn({
      document: documentOf(conversation),
      conversation,
      now: () => NOW,
    });

    expect(result.draft).toBeNull();
    expect(result.conversation).toBe(conversation);
  });
});

describe("S2-3.3 撤回后的标题", () => {
  it("撤回首轮且标题来自 AI 时恢复临时标题", () => {
    const conversation = emptyConversation({
      title: "注意力机制入门",
      titleSource: "ai",
      turns: [
        question(
          "注意力机制是什么？它的起源、主要变体与在自然语言处理里的典型应用分别有哪些？",
        ),
        answer("第一答"),
      ],
    });

    const result = removeLastTurn({
      document: documentOf(conversation),
      conversation,
      now: () => NOW,
    });

    expect(result.conversation.turns).toEqual([]);
    expect(result.conversation.title).toBe(
      "注意力机制是什么？它的起源、主要变体与在自然语言处理里的典型",
    );
    expect(result.conversation.titleSource).toBe("temp");
  });

  it("手动标题不被重试重置", () => {
    const conversation = emptyConversation({
      title: "我的标题",
      titleSource: "manual",
      turns: [question("第一问"), answer("第一答")],
    });

    const result = removeLastTurn({
      document: documentOf(conversation),
      conversation,
      now: () => NOW,
    });

    expect(result.conversation.title).toBe("我的标题");
    expect(result.conversation.titleSource).toBe("manual");
  });

  it("撤回首轮后新的首轮正常回答重新触发标题生成", async () => {
    const first = emptyConversation({
      title: "注意力机制入门",
      titleSource: "ai",
      turns: [question("第一问"), answer("第一答")],
    });
    const retracted = removeLastTurn({
      document: documentOf(first),
      conversation: first,
      now: () => NOW,
    }).conversation;

    const recorded = routedTransport("第二次标题");
    const result = await runAsk({
      conversation: retracted,
      question: "重新问一次",
      attachment: { title: "文献标题", abstract: "" },
      transport: recorded.transport,
    });

    expect(result.titleTask).not.toBeNull();
    const content = await result.titleTask;
    expect(normalizeAiTitle(content ?? "")).toBe("第二次标题");
    expect(recorded.requests).toHaveLength(2);
    expect(recorded.requests[1]!.body.stream).toBe(false);
    expect(recorded.requests[1]!.body.messages[0].content).toContain(
      "重新问一次",
    );

    const applied = applyAiTitle({
      document: documentOf(result.conversation),
      conversationId: result.conversation.id,
      content: content ?? "",
      now: () => NOW,
    });
    expect(applied?.conversation.title).toBe("第二次标题");
    expect(applied?.conversation.titleSource).toBe("ai");
  });

  it("撤回非首轮时保留已有的 AI 标题", () => {
    const conversation = emptyConversation({
      title: "注意力机制入门",
      titleSource: "ai",
      turns: [
        question("第一问"),
        answer("第一答"),
        question("第二问"),
        answer("第二答"),
      ],
    });

    const result = removeLastTurn({
      document: documentOf(conversation),
      conversation,
      now: () => NOW,
    });

    expect(result.conversation.title).toBe("注意力机制入门");
    expect(result.conversation.titleSource).toBe("ai");
  });
});

describe("S2-3.4 撤回后重发", () => {
  it("三种终态撤回后，历史只回放保留下来的轮次与本轮提问", async () => {
    const controller = new AbortController();
    const stoppedRun = recordTransport((_url, init) =>
      abortableSSE(
        [sseData(answerChunk("半截回答"))],
        init.signal as AbortSignal,
      ),
    );
    const first = await runAsk({
      transport: stoppedRun.transport,
      question: "第一问",
      signal: controller.signal,
      onUpdate: (progress) => {
        if (progress.content === "半截回答") {
          controller.abort();
        }
      },
    });
    expect(first.answer.status).toBe("stopped");

    const errorRun = recordTransport(() =>
      errorResponse(400, "This model's maximum context length is 8192 tokens"),
    );
    const second = await runAsk({
      transport: errorRun.transport,
      conversation: first.conversation,
      question: "第二问",
    });
    expect(second.answer.status).toBe("stopped");
    expect(second.answer.errorText).toBe(CONTEXT_LIMIT_SUMMARY);

    const retracted = removeLastTurn({
      document: documentOf(second.conversation),
      conversation: second.conversation,
      now: () => NOW,
    }).conversation;
    expect(retracted.turns).toHaveLength(2);

    const resend = recordTransport(() =>
      scriptedSSE([sseData(answerChunk("第三答")), DONE]),
    );
    const result = await runAsk({
      transport: resend.transport,
      conversation: retracted,
      question: "改过的第三问",
    });

    const messages = resend.requests[0]!.body.messages as ChatMessage[];
    expect(messages.slice(1).map(textOf)).toEqual([
      "第一问",
      "半截回答",
      "改过的第三问",
    ]);
    expect(result.conversation.turns).toHaveLength(4);
    expect(result.conversation.turns[3]).toEqual(result.answer);
  });
});

describe("S2-3.3 移除末轮时的引用释放", () => {
  const imageEntry: ImageEntry = {
    hash: "hash-a",
    mimeType: "image/png",
    width: 40,
    height: 40,
    byteLength: 1024,
    referenceCount: 1,
  };

  it("引用归零的图片进入 orphanedImages，传入的文档不被就地修改", () => {
    const conversation = emptyConversation({
      turns: [
        question("第一问", { imageHashes: ["hash-a"] }),
        answer("第一答"),
      ],
    });
    const document: ConversationDocument = {
      ...documentOf(conversation),
      images: { "hash-a": imageEntry },
    };

    const result = removeLastTurn({ document, conversation, now: () => NOW });

    expect(result.draft?.imageHashes).toEqual(["hash-a"]);
    expect(
      result.document.images?.["hash-a"],
      "引用归零的条目应从文档移除",
    ).toBeUndefined();
    expect(result.orphanedImages).toEqual(["hash-a"]);
    expect(
      document.images?.["hash-a"]?.referenceCount,
      "传入的文档被就地修改了",
    ).toBe(1);
  });

  it("同一张图还有别的提问在用时只减引用，不进 orphanedImages", () => {
    const conversation = emptyConversation({
      turns: [
        question("第一问", { imageHashes: ["hash-a"] }),
        answer("第一答"),
        question("第二问", { imageHashes: ["hash-a"] }),
        answer("第二答"),
      ],
    });
    const document: ConversationDocument = {
      ...documentOf(conversation),
      images: { "hash-a": { ...imageEntry, referenceCount: 2 } },
    };

    const result = removeLastTurn({ document, conversation, now: () => NOW });

    expect(result.document.images?.["hash-a"]?.referenceCount).toBe(1);
    expect(result.orphanedImages).toEqual([]);
  });

  it("带全文的提问同时释放全文引用", () => {
    const conversation = emptyConversation({
      turns: [question("第一问", { fullTextHash: "full-a" }), answer("第一答")],
    });
    const document: ConversationDocument = {
      ...documentOf(conversation),
      fullTexts: {
        "full-a": { hash: "full-a", text: "全文", referenceCount: 1 },
      },
    };

    const result = removeLastTurn({ document, conversation, now: () => NOW });

    expect(result.document.fullTexts?.["full-a"]).toBeUndefined();
    expect(result.draft).toEqual({
      text: "第一问",
      selection: null,
      imageHashes: [],
    });
  });

  it("撤回不影响手动改名用例与既有标题来源", () => {
    const conversation = emptyConversation({
      turns: [question("第一问"), answer("第一答")],
    });
    const renamed = rename({
      document: documentOf(conversation),
      conversationId: conversation.id,
      title: "手动标题",
      now: () => NOW,
    });
    const manual = renamed.conversations[0]!;

    const result = removeLastTurn({
      document: documentOf(manual),
      conversation: manual,
      now: () => NOW,
    });

    expect(result.conversation.title).toBe("手动标题");
    expect(result.conversation.titleSource).toBe("manual");
  });
});
