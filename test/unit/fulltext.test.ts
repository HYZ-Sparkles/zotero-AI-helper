import { describe, expect, it } from "vitest";
import { CONVERSATION_SCHEMA_VERSION } from "../../src/modules/conversation/schema";
import type {
  Conversation,
  ConversationDocument,
} from "../../src/modules/conversation/schema";
import { setCarryFullText } from "../../src/modules/conversation/service";
import {
  cacheFullText,
  composeFullText,
  conversationFullText,
  extractFullText,
  registerFullTextReference,
  releaseFullTextReferences,
} from "../../src/modules/materials/fullTextCache";
import {
  answerChunk,
  defaultAttachment,
  defaultModel,
  defaultProfile,
  DONE,
  emptyConversation,
  recordTransport,
  runAsk,
  scriptedSSE,
  sseData,
} from "./harness";

const PAGE_2_SENTENCE =
  "SEAM2-FULLTEXT-7Q 第二页正文：注意力机制最早由机器翻译引入。";
const PAGE_3_SENTENCE = "第三页正文：随后扩展到视觉与语音任务。";
const SELECTED_TEXT = "注意力机制是一种加权求和方法。";
const CROSS_PAGE_SELECTED_TEXT =
  "注意力机制是一种加权求和方法。随后扩展到视觉与语音任务。";

function answered(content = "第二页讲的是机器翻译。") {
  return () => scriptedSSE([sseData(answerChunk(content)), DONE]);
}

function occurrencesOf(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function fullTextOf(
  pages: Record<number, string> = {
    1: "第一页正文：引言。",
    2: PAGE_2_SENTENCE,
    3: PAGE_3_SENTENCE,
  },
): string {
  return Object.keys(pages)
    .map((page) => Number(page))
    .sort((left, right) => left - right)
    .map((page) => `第 ${page} 页\n${pages[page]}`)
    .join("\n\n");
}

function attachment() {
  return { ...defaultAttachment, fullText: fullTextOf() };
}

function documentWith(conversation?: Conversation): ConversationDocument {
  return {
    schemaVersion: CONVERSATION_SCHEMA_VERSION,
    libraryID: 1,
    activeConversationId: conversation?.id ?? "",
    conversations: conversation ? [conversation] : [],
  };
}

function pdfDocument(pages: Record<number, string[]>) {
  const pageNumbers = Object.keys(pages).map((page) => Number(page));
  return {
    numPages: Math.max(...pageNumbers),
    getPage(pageNumber: number) {
      const items = pages[pageNumber];
      if (!items) {
        return Promise.reject(new Error("page unavailable"));
      }
      return Promise.resolve({
        getTextContent() {
          return Promise.resolve({
            items: items.map((str, index) => ({
              str,
              hasEOL: index === items.length - 1,
            })),
          });
        },
      });
    },
  };
}

describe("S1-1 / 1-2 携带全文进入前部 system", () => {
  it("开启时 system 含整篇全文，且不再单独附摘要", async () => {
    const recorded = recordTransport(answered());
    await runAsk({
      transport: recorded.transport,
      conversation: emptyConversation({ carryFullText: true }),
      attachment: attachment(),
      question: "这篇文献第 2 页讲了什么？",
    });

    const [system, user] = recorded.requests[0].body.messages;
    expect(system.role).toBe("system");
    expect(system.content).toContain("文献全文");
    expect(system.content).toContain(PAGE_2_SENTENCE);
    expect(system.content).not.toContain("文献摘要");
    expect(system.content).not.toContain(defaultAttachment.abstract);
    expect(user.content).toBe("这篇文献第 2 页讲了什么？");
  });

  it("关闭时只带摘要，不携带全文", async () => {
    const recorded = recordTransport(answered());
    await runAsk({
      transport: recorded.transport,
      conversation: emptyConversation({ carryFullText: false }),
      attachment: attachment(),
    });

    const [system] = recorded.requests[0].body.messages;
    expect(system.content).toContain("文献摘要");
    expect(system.content).toContain(defaultAttachment.abstract);
    expect(system.content).not.toContain("文献全文");
    expect(system.content).not.toContain(PAGE_2_SENTENCE);
  });

  it("父文献没有摘要时省略摘要，不回退读取第一页", async () => {
    const recorded = recordTransport(answered());
    await runAsk({
      transport: recorded.transport,
      attachment: { title: "没有摘要的文献", abstract: "" },
    });

    const [system] = recorded.requests[0].body.messages;
    expect(system.content).toContain("没有摘要的文献");
    expect(system.content).not.toContain("文献摘要");
    expect(system.content).not.toContain("文献全文");
    expect(system.content).not.toContain("引言");
  });

  it("提取结果为空时不发送空全文，也不冒充全文", async () => {
    const recorded = recordTransport(answered());
    await runAsk({
      transport: recorded.transport,
      conversation: emptyConversation({ carryFullText: true }),
      attachment: { title: "扫描版文献", abstract: "", fullText: "   " },
    });

    const [system] = recorded.requests[0].body.messages;
    expect(system.content).not.toContain("文献全文");
  });

  it("开启携带全文时选中文字只附选中文字与页码，不重复所在页的页文本", async () => {
    const recorded = recordTransport(answered());
    await runAsk({
      transport: recorded.transport,
      conversation: emptyConversation({ carryFullText: true }),
      attachment: attachment(),
      question: "这一页在整篇里起什么作用？",
      material: {
        selection: { text: SELECTED_TEXT, pageNumbers: [2] },
        imageHashes: [],
        carryFullText: true,
      },
      pageTexts: { 2: PAGE_2_SENTENCE },
    });

    const [system, user] = recorded.requests[0].body.messages;
    expect(system.content).toContain(PAGE_2_SENTENCE);
    expect(user.content).toContain("第 2 页选中文字");
    expect(user.content).toContain(SELECTED_TEXT);
    expect(user.content).not.toContain("第 2 页全文");
    expect(user.content).not.toContain(PAGE_2_SENTENCE);
  });

  it("跨页选中文字 + 携带全文时，两页的页文本都只在全文里出现一次", async () => {
    const recorded = recordTransport(answered());
    await runAsk({
      transport: recorded.transport,
      conversation: emptyConversation({ carryFullText: true }),
      attachment: attachment(),
      question: "这两页在整篇里起什么作用？",
      material: {
        selection: { text: CROSS_PAGE_SELECTED_TEXT, pageNumbers: [2, 3] },
        imageHashes: [],
        carryFullText: true,
      },
      pageTexts: { 2: PAGE_2_SENTENCE, 3: PAGE_3_SENTENCE },
    });

    const [system, user] = recorded.requests[0].body.messages;
    expect(system.content).toContain(PAGE_2_SENTENCE);
    expect(system.content).toContain(PAGE_3_SENTENCE);
    expect(user.content).toContain("第 2、3 页选中文字");
    expect(user.content).toContain(CROSS_PAGE_SELECTED_TEXT);
    expect(user.content).not.toContain("第 2 页全文");
    expect(user.content).not.toContain("第 3 页全文");

    const request = JSON.stringify(recorded.requests[0].body);
    expect(occurrencesOf(request, PAGE_2_SENTENCE)).toBe(1);
    expect(occurrencesOf(request, PAGE_3_SENTENCE)).toBe(1);
  });

  it("先前的提问按各自记录的材料回放：早先的选中文字页文本仍在 user 消息里", async () => {
    const earlier = {
      kind: "question" as const,
      id: "turn-question-fulltext-1",
      text: "这段说的什么？",
      createdAt: 1,
      material: {
        selection: { text: SELECTED_TEXT, pageNumbers: [2] },
        imageHashes: [],
        carryFullText: false,
      },
      profileId: defaultProfile.id,
      modelId: defaultModel.id,
    };
    const answer = {
      kind: "answer" as const,
      id: "turn-answer-fulltext-1",
      content: "这段讲的是加权求和。",
      status: "ok" as const,
    };

    const recorded = recordTransport(answered());
    await runAsk({
      transport: recorded.transport,
      conversation: emptyConversation({
        carryFullText: true,
        turns: [earlier, answer],
      }),
      attachment: attachment(),
      question: "那整篇呢？",
      pageTexts: { 2: PAGE_2_SENTENCE },
    });

    const [system, replayed] = recorded.requests[0].body.messages;
    expect(system.content).toContain(PAGE_2_SENTENCE);
    expect(replayed.content).toContain(SELECTED_TEXT);
    expect(replayed.content).toContain(PAGE_2_SENTENCE);
  });
});

describe("S1-1 对话级开关", () => {
  it("开关切换写回对话，下一个请求立即按新状态装配", async () => {
    const conversation = emptyConversation();
    const document = documentWith(conversation);

    const opened = setCarryFullText({
      document,
      conversation,
      carryFullText: true,
      fullText: { hash: "hash-fulltext-1", text: fullTextOf() },
      now: () => 2_000,
    });
    expect(opened.conversation.carryFullText).toBe(true);
    expect(opened.conversation.updatedAt).toBe(2_000);
    expect(opened.document.conversations[0].carryFullText).toBe(true);
    expect(opened.document.fullTexts?.["hash-fulltext-1"].text).toBe(
      fullTextOf(),
    );

    const recorded = recordTransport(answered());
    const { question } = await runAsk({
      transport: recorded.transport,
      conversation: opened.conversation,
      attachment: {
        ...attachment(),
        fullText: opened.document.fullTexts!["hash-fulltext-1"].text,
      },
      material: {
        imageHashes: [],
        carryFullText: opened.conversation.carryFullText,
        fullTextHash: "hash-fulltext-1",
      },
    });

    const [system] = recorded.requests[0].body.messages;
    expect(system.content).toContain(PAGE_2_SENTENCE);
    expect(system.content).not.toContain("文献摘要");
    expect(question.material.carryFullText).toBe(true);
    expect(question.material.fullTextHash).toBe("hash-fulltext-1");

    const closed = setCarryFullText({
      document: opened.document,
      conversation: opened.conversation,
      carryFullText: false,
      now: () => 3_000,
    });
    expect(closed.conversation.carryFullText).toBe(false);
    expect(closed.document.conversations[0].carryFullText).toBe(false);

    const second = recordTransport(answered());
    await runAsk({
      transport: second.transport,
      conversation: closed.conversation,
      attachment: { ...attachment(), fullText: undefined },
      material: { imageHashes: [], carryFullText: false },
    });
    const [secondSystem] = second.requests[0].body.messages;
    expect(secondSystem.content).not.toContain("文献全文");
    expect(secondSystem.content).toContain("文献摘要");
  });

  it("开关按对话保存，不影响同一 PDF 附件里的其他对话", () => {
    const current = emptyConversation({ id: "conversation-a" });
    const other = emptyConversation({ id: "conversation-b" });
    const document: ConversationDocument = {
      schemaVersion: CONVERSATION_SCHEMA_VERSION,
      libraryID: 1,
      activeConversationId: current.id,
      conversations: [current, other],
    };

    const next = setCarryFullText({
      document,
      conversation: current,
      carryFullText: true,
    });

    expect(
      next.document.conversations.find((item) => item.id === "conversation-b")
        ?.carryFullText,
    ).toBe(false);
    expect(next.conversation.carryFullText).toBe(true);
  });
});

describe("S2-4.1 / 4.2 全文提取与缓存", () => {
  it("按页提取全文，页码从 1 起并保留页边界", async () => {
    const material = await extractFullText(
      pdfDocument({
        1: ["第一页正文：引言。"],
        2: ["SEAM2-FULLTEXT-7Q 第二页正文：", "注意力机制最早由机器翻译引入。"],
        3: ["第三页正文：随后扩展到视觉与语音任务。"],
      }),
    );

    expect(material?.text).toBe(
      [
        "第 1 页",
        "第一页正文：引言。",
        "",
        "第 2 页",
        "SEAM2-FULLTEXT-7Q 第二页正文：注意力机制最早由机器翻译引入。",
        "",
        "第 3 页",
        "第三页正文：随后扩展到视觉与语音任务。",
      ].join("\n"),
    );
    expect(material?.hash).toMatch(/^[0-9a-f]{32}$/);
  });

  it("扫描版或没有文本层时提取结果为空，不产生材料", async () => {
    expect(await extractFullText(pdfDocument({ 1: [], 2: [] }))).toBeNull();
    expect(await extractFullText(null)).toBeNull();
    expect(composeFullText({})).toBe("");
  });

  it("同一内容 hash 只保留一份文本，引用计数随提问累加", async () => {
    const material = { hash: "hash-dedupe", text: fullTextOf() };
    const document = documentWith(emptyConversation());

    const cached = cacheFullText(document, material);
    const again = cacheFullText(cached, { ...material, text: material.text });
    expect(Object.keys(again.fullTexts ?? {})).toEqual(["hash-dedupe"]);
    expect(again.fullTexts?.["hash-dedupe"].referenceCount).toBe(0);

    const once = registerFullTextReference(again, "hash-dedupe");
    const twice = registerFullTextReference(once, "hash-dedupe");
    expect(twice.fullTexts?.["hash-dedupe"].referenceCount).toBe(2);

    const released = releaseFullTextReferences(twice, [
      "hash-dedupe",
      "hash-dedupe",
    ]);
    expect(released.fullTexts?.["hash-dedupe"]).toBeUndefined();
  });

  it("对话优先复用自己记录的那份全文，未提问过时退回文档里唯一的一份", () => {
    const asked = emptyConversation({ id: "conversation-asked" });
    const blank = emptyConversation({ id: "conversation-blank" });
    const document: ConversationDocument = {
      schemaVersion: CONVERSATION_SCHEMA_VERSION,
      libraryID: 1,
      activeConversationId: asked.id,
      conversations: [asked, blank],
    };
    const cached = cacheFullText(document, {
      hash: "hash-reuse",
      text: fullTextOf(),
    });
    expect(conversationFullText(cached, blank)?.hash).toBe("hash-reuse");

    const question = {
      kind: "question" as const,
      id: "turn-question-reuse",
      text: "第 2 页讲了什么？",
      createdAt: 1,
      material: {
        imageHashes: [],
        carryFullText: true,
        fullTextHash: "hash-reuse",
      },
      profileId: defaultProfile.id,
      modelId: defaultModel.id,
    };
    const withTurn = cacheFullText(
      {
        ...cached,
        conversations: [{ ...asked, turns: [question] }, blank],
      },
      { hash: "hash-stale", text: "旧版本全文" },
    );
    expect(
      conversationFullText(withTurn, withTurn.conversations[0])?.text,
    ).toBe(fullTextOf());
    expect(
      conversationFullText(withTurn, withTurn.conversations[1]),
    ).toBeNull();
  });
});
