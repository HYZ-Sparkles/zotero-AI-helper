import { describe, expect, it } from "vitest";
import { annotationPageNumbers } from "../../src/modules/materials/materials";
import { getPageText } from "../../src/modules/materials/pageText";
import {
  answerChunk,
  DONE,
  emptyConversation,
  recordTransport,
  runAsk,
  scriptedSSE,
  sseData,
} from "./harness";

const SELECTED_TEXT = "注意力机制是一种加权求和方法。";
const PAGE_3_TEXT = "第三页正文：注意力机制最早由机器翻译任务引入。";
const PAGE_4_TEXT = "第四页正文：随后扩展到视觉与语音任务。";

function answered(content = "这段讲的是加权求和。") {
  return () => scriptedSSE([sseData(answerChunk(content)), DONE]);
}

function withSelection(
  text: string,
  pageNumbers: number[],
  carryFullText = false,
) {
  return { selection: { text, pageNumbers }, imageHashes: [], carryFullText };
}

describe("S1-2 选中文字的请求材料", () => {
  it("单页选中文字携带选中文字、页码与所在页的页文本", async () => {
    const recorded = recordTransport(answered());
    await runAsk({
      transport: recorded.transport,
      question: "这段说的什么？",
      material: withSelection(SELECTED_TEXT, [3]),
      pageTexts: { 3: PAGE_3_TEXT },
    });

    const [request] = recorded.requests;
    const [system, user] = request.body.messages;
    expect(system.role).toBe("system");
    expect(system.content).not.toContain(SELECTED_TEXT);
    expect(system.content).not.toContain(PAGE_3_TEXT);

    expect(user.role).toBe("user");
    expect(user.content).toContain("第 3 页");
    expect(user.content).toContain(SELECTED_TEXT);
    expect(user.content).toContain(PAGE_3_TEXT);
    expect(user.content).toContain("这段说的什么？");
  });

  it("跨页选中文字携带所有所在页的页文本且按页码顺序", async () => {
    const recorded = recordTransport(answered());
    await runAsk({
      transport: recorded.transport,
      question: "跨页这段在讲什么？",
      material: withSelection(SELECTED_TEXT, [3, 4]),
      pageTexts: { 3: PAGE_3_TEXT, 4: PAGE_4_TEXT },
    });

    const [, user] = recorded.requests[0].body.messages;
    expect(user.content).toContain("第 3、4 页");
    expect(user.content).toContain(PAGE_3_TEXT);
    expect(user.content).toContain(PAGE_4_TEXT);
    expect(user.content.indexOf(PAGE_3_TEXT)).toBeLessThan(
      user.content.indexOf(PAGE_4_TEXT),
    );
  });

  it("携带全文开启时只附选中文字与页码，不重复页文本", async () => {
    const recorded = recordTransport(answered());
    await runAsk({
      transport: recorded.transport,
      question: "全文里怎么说？",
      material: withSelection(SELECTED_TEXT, [3], true),
      pageTexts: { 3: PAGE_3_TEXT },
    });

    const [system, user] = recorded.requests[0].body.messages;
    expect(system.content).toContain("文献全文");
    expect(system.content).toContain("注意力机制最早由机器翻译任务引入");
    expect(user.content).toContain(SELECTED_TEXT);
    expect(user.content).toContain("第 3 页");
    expect(user.content).not.toContain(PAGE_3_TEXT);
  });

  it("先前的提问的选中文字与页码在后续请求中原样回放", async () => {
    const earlier = {
      kind: "question" as const,
      id: "turn-question-1",
      text: "这段说的什么？",
      createdAt: 1,
      material: withSelection(SELECTED_TEXT, [3]),
      profileId: "profile-1",
      modelId: "model-1",
    };
    const answer = {
      kind: "answer" as const,
      id: "turn-answer-1",
      content: "这段讲的是加权求和。",
      status: "ok" as const,
    };

    const recorded = recordTransport(answered());
    await runAsk({
      transport: recorded.transport,
      conversation: emptyConversation({ turns: [earlier, answer] }),
      question: "那它有什么局限？",
      material: withSelection("随后扩展到视觉任务。", [4]),
      pageTexts: { 4: PAGE_4_TEXT },
    });

    const [, replayed, secondAnswer, current] =
      recorded.requests[0].body.messages;
    expect(replayed.role).toBe("user");
    expect(replayed.content).toContain(SELECTED_TEXT);
    expect(replayed.content).toContain("第 3 页");
    expect(secondAnswer).toEqual({
      role: "assistant",
      content: "这段讲的是加权求和。",
    });
    expect(current.content).toContain("随后扩展到视觉任务。");
    expect(current.content).toContain("第 4 页");
    expect(current.content).toContain(PAGE_4_TEXT);
  });

  it("选中文字与页码随提问固定，页文本不进入存档的提问材料", async () => {
    const recorded = recordTransport(answered());
    const { question } = await runAsk({
      transport: recorded.transport,
      material: withSelection(SELECTED_TEXT, [3]),
      pageTexts: { 3: PAGE_3_TEXT },
    });

    expect(question.material.selection).toEqual({
      text: SELECTED_TEXT,
      pageNumbers: [3],
    });
    expect(JSON.stringify(question.material)).not.toContain(PAGE_3_TEXT);
  });

  it("没有选中文字时提问内容保持原样", async () => {
    const recorded = recordTransport(answered());
    await runAsk({
      transport: recorded.transport,
      question: "什么是注意力机制？",
    });

    const [, user] = recorded.requests[0].body.messages;
    expect(user.content).toBe("什么是注意力机制？");
  });
});

describe("S1-2 划选 annotation 的所在页", () => {
  it("单页选中文字的页码从 1 开始", () => {
    expect(annotationPageNumbers({ position: { pageIndex: 2 } })).toEqual([3]);
  });

  it("跨页选中文字包含 nextPageRects 说明的第二页", () => {
    expect(
      annotationPageNumbers({
        position: { pageIndex: 2, nextPageRects: [[0, 0, 10, 10]] },
      }),
    ).toEqual([3, 4]);
  });

  it("缺少 position 时退回可解析的 pageLabel", () => {
    expect(annotationPageNumbers({ pageLabel: "12" })).toEqual([12]);
    expect(annotationPageNumbers({ pageLabel: "iv" })).toEqual([]);
  });
});

describe("S1-2 按页提取 PDF 文本", () => {
  const pdfDocument = {
    numPages: 3,
    getPage(pageNumber: number) {
      return Promise.resolve({
        getTextContent() {
          if (pageNumber === 1) {
            return Promise.resolve({
              items: [
                { str: "第一页首行", hasEOL: true },
                { str: "第一页次行", hasEOL: false },
              ],
            });
          }
          if (pageNumber === 2) {
            return Promise.resolve({
              items: [{ str: "没有换行标记的第二页", hasEOL: false }],
            });
          }
          return Promise.reject(new Error("page unavailable"));
        },
      });
    },
  };

  it("按页组合文本项、保留页边界并用从 1 开始的页码", async () => {
    const texts = await getPageText(pdfDocument, [1, 2]);
    expect(texts).toEqual({
      1: "第一页首行\n第一页次行",
      2: "没有换行标记的第二页",
    });
  });

  it("取不到文本的页不产生条目", async () => {
    const texts = await getPageText(pdfDocument, [3]);
    expect(texts).toEqual({});
  });
});
