import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatOutcome } from "../../src/modules/pipeline/chat";
import {
  beginTurn,
  projectForPersist,
  settleAnswer,
} from "../../src/modules/conversation/service";
import type {
  AnswerTurn,
  Conversation,
  ConversationDocument,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import { CONVERSATION_SCHEMA_VERSION } from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  conversationsDir,
  emptyConversationDocument,
  loadConversationDocument,
} from "../../src/modules/conversation/store";
import {
  hostStorage,
  installHostStorage,
} from "../../src/modules/storage/hostStorage";
import { createMemoryHostStorage } from "./hostStorage";
import { defaultModel, defaultProfile, emptyConversation } from "./harness";

const NOW = 1_700_000_000_500;

function question(text: string): QuestionTurn {
  return {
    kind: "question",
    id: "question-1",
    text,
    createdAt: 1_700_000_000_000,
    material: { imageHashes: [], carryFullText: false },
    profileId: defaultProfile.id,
    modelId: defaultModel.id,
  };
}

function answer(overrides: Partial<AnswerTurn> = {}): AnswerTurn {
  return {
    kind: "answer",
    id: "answer-1",
    content: "注意力机制是一种加权求和方法。",
    status: "ok",
    ...overrides,
  };
}

function begun(overrides: { conversation?: Conversation; text?: string } = {}) {
  return beginTurn({
    conversation: overrides.conversation ?? emptyConversation(),
    text: overrides.text ?? "什么是注意力机制？",
    profile: defaultProfile,
    model: defaultModel,
    now: () => NOW,
    newId: (() => {
      let next = 0;
      return () => `id-${++next}`;
    })(),
  });
}

function settled(outcome: ChatOutcome, conversation = streaming()) {
  return settleAnswer({
    conversation,
    conversationId: conversation.id,
    answerId: "answer-1",
    outcome,
    model: defaultModel,
  });
}

/** 发送后、终态前的一轮：提问 + 流式回答。 */
function streaming(): Conversation {
  return emptyConversation({
    turns: [
      question("什么是注意力机制？"),
      answer({ content: "", status: "streaming" }),
    ],
  });
}

function documentOf(...conversations: Conversation[]): ConversationDocument {
  return {
    ...emptyConversationDocument(1),
    activeConversationId: conversations[0]?.id ?? "",
    conversations,
  };
}

describe("发送即入对话", () => {
  it("提问与一个空的流式回答一起追加，两个 id 此刻生成", () => {
    const result = begun();

    expect(result.conversation.turns).toEqual([result.question, result.answer]);
    expect(result.answer).toEqual({
      kind: "answer",
      id: "id-2",
      content: "",
      status: "streaming",
    });
    expect(result.question.id).toBe("id-1");
  });

  it("首轮临时标题取提问前 30 字，updatedAt 与模型记忆随之更新", () => {
    const text =
      "请概括这篇文献在注意力机制上的主要结论以及它与其他工作的差异之处";
    const next = begun({
      conversation: emptyConversation({ title: "新对话" }),
      text,
    }).conversation;

    expect(next.title).toBe(text.slice(0, 30));
    expect(next.titleSource).toBe("temp");
    expect(next.updatedAt).toBe(NOW);
    expect(next.currentProfileId).toBe(defaultProfile.id);
    expect(next.modelByProfile).toEqual({
      [defaultProfile.id]: defaultModel.id,
    });
  });

  it("已有标题不被后续轮次改写", () => {
    const conversation = emptyConversation({
      title: "注意力机制综述",
      titleSource: "manual",
      turns: [question("第一问"), answer()],
    });

    const next = begun({ conversation, text: "第二问" }).conversation;

    expect(next.title).toBe("注意力机制综述");
    expect(next.titleSource).toBe("manual");
    expect(next.turns).toHaveLength(4);
  });
});

describe("终态落回末轮回答", () => {
  it("正常完成写入正文、思考过程与上下文窗口，回答 id 不变", () => {
    const result = settled({
      status: "ok",
      content: "注意力机制是一种加权求和方法。",
      reasoning: "先看摘要再看结论。",
      usage: { prompt: 120, completion: 30, total: 150, cached: 64 },
    });

    expect(result.answer).toMatchObject({
      id: "answer-1",
      status: "ok",
      content: "注意力机制是一种加权求和方法。",
      reasoning: "先看摘要再看结论。",
      usage: {
        prompt: 120,
        completion: 30,
        total: 150,
        cached: 64,
        contextWindow: 128000,
      },
    });
    expect(result.conversation.turns[1]).toEqual(result.answer);
  });

  it("停止保留半截回答且不写 errorText", () => {
    const result = settled({
      status: "stopped",
      content: "半截回答",
      reasoning: "",
    });

    expect(result.answer).toEqual({
      kind: "answer",
      id: "answer-1",
      content: "半截回答",
      status: "stopped",
    });
  });

  it("断开的一轮写入 stopped 与归一化摘要", () => {
    const result = settled({
      status: "stopped",
      content: "",
      reasoning: "",
      errorText: "连接断开",
    });

    expect(result.answer).toMatchObject({
      status: "stopped",
      errorText: "连接断开",
    });
  });

  it("对话 id 对不上时对话原样返回", () => {
    const conversation = streaming();

    const result = settleAnswer({
      conversation,
      conversationId: "another-conversation",
      answerId: "answer-1",
      outcome: { status: "ok", content: "别处的回答", reasoning: "" },
      model: defaultModel,
    });

    expect(result.conversation).toBe(conversation);
    expect(result.answer.content).toBe("别处的回答");
  });
});

describe("落盘投影", () => {
  it("流式中的回答按 stopped 投影且不带 errorText", () => {
    const conversation = streaming();

    const projected = projectForPersist(documentOf(conversation));

    expect(projected.conversations[0]?.turns[1]).toEqual({
      kind: "answer",
      id: "answer-1",
      content: "",
      status: "stopped",
    });
    expect(conversation.turns[1]).toMatchObject({ status: "streaming" });
  });

  it("一条轮次都没有的对话不进落盘", () => {
    const empty = emptyConversation({ id: "conversation-empty" });
    const asked = emptyConversation({
      id: "conversation-asked",
      turns: [question("第一问"), answer()],
    });

    const projected = projectForPersist(documentOf(empty, asked));

    expect(projected.conversations.map((item) => item.id)).toEqual([
      "conversation-asked",
    ]);
  });

  it("终态回答原样落盘", () => {
    const stopped = emptyConversation({
      turns: [
        question("第一问"),
        answer({ status: "stopped", content: "半截" }),
      ],
    });

    expect(projectForPersist(documentOf(stopped)).conversations[0]).toEqual(
      stopped,
    );
  });
});

describe("S2-10.1 旧 schema 的对话文件", () => {
  beforeEach(() => {
    installHostStorage(createMemoryHostStorage());
  });

  afterEach(() => {
    installHostStorage(null);
  });

  it("schema 版本升到 3", () => {
    expect(CONVERSATION_SCHEMA_VERSION).toBe(3);
    expect(emptyConversationDocument(1).schemaVersion).toBe(3);
  });

  it("schemaVersion 2 的旧文件不迁移，被改名隔离", async () => {
    const key = "KEY00010";
    const path = conversationFilePath(key);
    await hostStorage().makeDirectory(conversationsDir());
    await hostStorage().writeUTF8(
      path,
      JSON.stringify({
        schemaVersion: 2,
        libraryID: 1,
        activeConversationId: "conversation-old",
        conversations: [
          {
            ...emptyConversation({ id: "conversation-old" }),
            turns: [question("旧的一问"), answer()],
          },
        ],
      }),
    );

    const loaded = await loadConversationDocument(key);

    expect(loaded.status).toBe("corrupt");
    expect(loaded.document).toBeNull();
    expect(await hostStorage().exists(path)).toBe(false);
    const names = (await hostStorage().listEntries(conversationsDir())).map(
      (entry) => entry.name,
    );
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^KEY00010\.json\.corrupt-\d+$/);
  });

  it("schemaVersion 1 的旧文件（含 error 轮）被改名隔离，原路径不再存在", async () => {
    const key = "KEY00009";
    const path = conversationFilePath(key);
    await hostStorage().makeDirectory(conversationsDir());
    await hostStorage().writeUTF8(
      path,
      JSON.stringify({
        schemaVersion: 1,
        libraryID: 1,
        activeConversationId: "conversation-old",
        conversations: [
          {
            ...emptyConversation({ id: "conversation-old" }),
            turns: [
              question("旧的一问"),
              {
                kind: "answer",
                id: "answer-old",
                content: "",
                status: "error",
                errorText: "超过模型的上下文窗口",
              },
            ],
          },
        ],
      }),
    );

    const loaded = await loadConversationDocument(key);

    expect(loaded.status).toBe("corrupt");
    expect(loaded.document).toBeNull();
    expect(await hostStorage().exists(path)).toBe(false);
    const names = (await hostStorage().listEntries(conversationsDir())).map(
      (entry) => entry.name,
    );
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^KEY00009\.json\.corrupt-\d+$/);
    expect((await loadConversationDocument(key)).status).toBe("absent");
  });
});
