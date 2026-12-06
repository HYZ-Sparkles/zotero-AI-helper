import { describe, expect, it } from "vitest";
import {
  appendTerminalTurn,
  type TerminalTurnInput,
} from "../../src/modules/conversation/service";
import type {
  AnswerTurn,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import { defaultModel, defaultProfile, emptyConversation } from "./harness";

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

function append(overrides: Partial<TerminalTurnInput> = {}) {
  return appendTerminalTurn({
    conversation: emptyConversation(),
    question: question("什么是注意力机制？"),
    answer: answer(),
    now: () => 1_700_000_000_500,
    ...overrides,
  });
}

describe("终态落回对话", () => {
  it("首轮提问与回答按原样追加，临时标题取提问前 30 字", () => {
    const text =
      "请概括这篇文献在注意力机制上的主要结论以及它与其他工作的差异之处";
    const conversation = emptyConversation({ title: "新对话" });
    const next = append({ conversation, question: question(text) });

    expect(next.turns.map((turn) => turn.kind)).toEqual(["question", "answer"]);
    expect(next.turns[0]).toEqual(question(text));
    expect(next.title).toBe(text.slice(0, 30));
    expect(next.titleSource).toBe("temp");
    expect(next.updatedAt).toBe(1_700_000_000_500);
    expect(conversation.turns).toEqual([]);
  });

  it("已有标题不被后续轮次改写", () => {
    const conversation = emptyConversation({
      title: "注意力机制综述",
      titleSource: "manual",
      turns: [question("第一问"), answer()],
    });
    const next = append({ conversation, question: question("第二问") });

    expect(next.title).toBe("注意力机制综述");
    expect(next.titleSource).toBe("manual");
    expect(next.turns).toHaveLength(4);
  });

  it("停止与出错终态保留状态、半截回答与错误摘要", () => {
    const stopped = append({
      answer: answer({ content: "半截回答", status: "stopped" }),
    });
    const failed = append({
      answer: answer({
        content: "",
        status: "error",
        errorText: "超过模型的上下文窗口",
      }),
    });

    expect(stopped.turns[1]).toMatchObject({
      status: "stopped",
      content: "半截回答",
    });
    expect(failed.turns[1]).toMatchObject({
      status: "error",
      errorText: "超过模型的上下文窗口",
    });
  });

  it("思考过程与用量随回答一起保存", () => {
    const next = append({
      answer: answer({
        reasoning: "先看摘要再看结论。",
        usage: { prompt: 120, completion: 30, total: 150, cached: 64 },
      }),
    });
    const saved = next.turns[1];

    expect(saved).toMatchObject({
      reasoning: "先看摘要再看结论。",
      usage: { prompt: 120, completion: 30, total: 150, cached: 64 },
    });
  });
});
