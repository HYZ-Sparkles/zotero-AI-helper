import { describe, expect, it } from "vitest";
import type {
  AnswerTurn,
  QuestionTurn,
  SelectionMaterial,
} from "../../src/modules/conversation/schema";
import { priorTurnMessages } from "../../src/modules/pipeline/priorTurns";
import type {
  ChatMessage,
  ImageRef,
} from "../../src/modules/pipeline/requestBuilder";
import {
  answerChunk,
  defaultModel,
  defaultProfile,
  DONE,
  emptyConversation,
  recordTransport,
  runAsk,
  scriptedSSE,
  sseData,
} from "./harness";

const SYSTEM = "系统指令";

interface QuestionOverrides {
  selection?: SelectionMaterial;
  imageHashes?: string[];
  carryFullText?: boolean;
}

function question(
  text: string,
  overrides: QuestionOverrides = {},
): QuestionTurn {
  return {
    kind: "question",
    id: `question-${text}`,
    text,
    createdAt: 1,
    material: {
      imageHashes: overrides.imageHashes ?? [],
      carryFullText: overrides.carryFullText ?? false,
      ...(overrides.selection ? { selection: overrides.selection } : {}),
    },
    profileId: defaultProfile.id,
    modelId: defaultModel.id,
  };
}

function answer(
  content: string,
  status: AnswerTurn["status"] = "ok",
  extra: { reasoning?: string; errorText?: string } = {},
): AnswerTurn {
  return {
    kind: "answer",
    id: `answer-${content || status}`,
    content,
    status,
    ...(extra.reasoning ? { reasoning: extra.reasoning } : {}),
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

function imageURLsOf(message: ChatMessage): string[] {
  if (typeof message.content === "string") {
    return [];
  }
  return message.content
    .filter((part) => part.type === "image_url")
    .map(
      (part) =>
        (part as { type: "image_url"; image_url: { url: string } }).image_url
          .url,
    );
}

function imagesOf(...hashes: string[]): ImageRef[] {
  return hashes.map((hash) => ({
    hash,
    dataURL: `data:image/png;base64,${hash}`,
  }));
}

describe("S1-3 先前的轮次按原样回放", () => {
  it("正常与没说完的两种终态都按原样回放，断开的一轮发半截内容", () => {
    const conversation = emptyConversation({
      turns: [
        question("第一问"),
        answer("第一答", "ok", { reasoning: "第一段思考过程" }),
        question("第二问"),
        answer("半截回答", "stopped", { reasoning: "第二段思考过程" }),
        question("第三问"),
        answer("断开的半截回答", "stopped", { errorText: "连接断开" }),
      ],
    });

    const messages = priorTurnMessages({
      system: SYSTEM,
      conversation,
      question: question("本轮提问"),
      multimodal: false,
    });

    expect(messages.map((message) => message.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
      "assistant",
      "user",
    ]);
    expect(messages[0]).toEqual({ role: "system", content: SYSTEM });
    expect(messages.slice(1).map(textOf)).toEqual([
      "第一问",
      "第一答",
      "第二问",
      "半截回答",
      "第三问",
      "断开的半截回答",
      "本轮提问",
    ]);
    expect(JSON.stringify(messages)).not.toContain("连接断开");
    expect(JSON.stringify(messages)).not.toContain("思考过程");
  });

  it("每条先前的提问只带自己的选中文字与页码，携带全文的提问不再重复页文本", () => {
    const conversation = emptyConversation({
      turns: [
        question("第一问", {
          selection: { text: "选中文字一", pageNumbers: [2] },
        }),
        answer("第一答"),
        question("第二问", {
          selection: { text: "选中文字二", pageNumbers: [5] },
          carryFullText: true,
        }),
        answer("第二答"),
      ],
    });

    const messages = priorTurnMessages({
      system: SYSTEM,
      conversation,
      question: question("本轮提问", {
        selection: { text: "选中文字三", pageNumbers: [7] },
      }),
      multimodal: false,
      pageTexts: { 2: "第二页正文", 5: "第五页正文", 7: "第七页正文" },
    });

    const first = textOf(messages[1]!);
    expect(first).toContain("第 2 页选中文字：\n选中文字一");
    expect(first).toContain("第 2 页全文：\n第二页正文");
    expect(first).toContain("第一问");

    const second = textOf(messages[3]!);
    expect(second).toContain("第 5 页选中文字：\n选中文字二");
    expect(second).not.toContain("第五页正文");
    expect(second).toContain("第二问");

    const current = textOf(messages[5]!);
    expect(current).toContain("第 7 页选中文字：\n选中文字三");
    expect(current).toContain("第 7 页全文：\n第七页正文");
    expect(current).toContain("本轮提问");
  });

  it("多模态时每条提问回放自己的图片，非多模态时在回放层整体剥落", () => {
    const conversation = emptyConversation({
      turns: [
        question("第一问", {
          imageHashes: ["hash-a"],
          selection: { text: "选中文字一", pageNumbers: [2] },
        }),
        answer("第一答"),
      ],
    });
    const current = question("本轮提问", { imageHashes: ["hash-b"] });
    const images = imagesOf("hash-a", "hash-b");

    const multimodal = priorTurnMessages({
      system: SYSTEM,
      conversation,
      question: current,
      multimodal: true,
      images,
    });
    expect(imageURLsOf(multimodal[1]!)).toEqual([
      "data:image/png;base64,hash-a",
    ]);
    expect(textOf(multimodal[1]!)).toContain("选中文字一");
    expect(imageURLsOf(multimodal[3]!)).toEqual([
      "data:image/png;base64,hash-b",
    ]);

    const textOnly = priorTurnMessages({
      system: SYSTEM,
      conversation,
      question: current,
      multimodal: false,
      images,
    });
    expect(JSON.stringify(textOnly)).not.toContain("image_url");
    expect(textOf(textOnly[1]!)).toContain("选中文字一");
    expect(textOf(textOnly[3]!)).toBe("本轮提问");
  });

  it("真实请求体与可见对话区一致：断开的一轮发半截内容，思考过程不进请求", async () => {
    const conversation = emptyConversation({
      turns: [
        question("第一问"),
        answer("半截回答", "stopped", { reasoning: "第一段思考过程" }),
        question("第二问"),
        answer("断开的半截回答", "stopped", { errorText: "连接断开" }),
      ],
    });
    const recorded = recordTransport(() =>
      scriptedSSE([sseData(answerChunk("新回答")), DONE]),
    );

    await runAsk({
      transport: recorded.transport,
      conversation,
      question: "第三问",
    });

    const messages = recorded.requests[0]!.body.messages as ChatMessage[];
    expect(messages.slice(1).map(textOf)).toEqual([
      "第一问",
      "半截回答",
      "第二问",
      "断开的半截回答",
      "第三问",
    ]);
    expect(JSON.stringify(messages)).not.toContain("连接断开");
    expect(JSON.stringify(messages)).not.toContain("第一段思考过程");
  });
});
