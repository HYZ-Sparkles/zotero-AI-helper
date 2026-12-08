import { describe, expect, it } from "vitest";
import type { AnswerTurn } from "../../src/modules/conversation/schema";
import {
  DONE,
  answerChunk,
  defaultModel,
  emptyConversation,
  reasoningChunk,
  recordTransport,
  runAsk,
  scriptedSSE,
  sseData,
} from "./harness";

const QUESTION = "什么是注意力机制？";
const REASONING = "先看提问里的关键词，再决定用一句话回答。";
const ANSWER = "注意力机制是一种加权求和方法。";

const priorAnswer: AnswerTurn = {
  kind: "answer",
  id: "answer-prior",
  content: "上一轮的回答正文。",
  reasoning: "上一轮的思考过程，绝不回放。",
  status: "ok",
};

const priorConversation = emptyConversation({
  turns: [
    {
      kind: "question",
      id: "question-prior",
      text: "上一轮的提问。",
      createdAt: 1_700_000_000_000,
      material: { imageHashes: [], carryFullText: false },
      profileId: "profile-1",
      modelId: "model-1",
    },
    priorAnswer,
  ],
});

function reasoningContentOf(result: Awaited<ReturnType<typeof runAsk>>) {
  return (result.answer as { reasoning?: string }).reasoning;
}

describe("S1-6 思考过程字段归一化", () => {
  it("reasoning_content 累积进思考过程，不混入正文", async () => {
    const { transport } = recordTransport(() =>
      scriptedSSE([
        sseData(reasoningChunk({ reasoning_content: "先看提问" })),
        sseData(reasoningChunk({ reasoning_content: "里的关键词。" })),
        sseData(answerChunk(ANSWER)),
        DONE,
      ]),
    );

    const result = await runAsk({ transport, question: QUESTION });

    expect(result.answer.status).toBe("ok");
    expect(reasoningContentOf(result)).toBe("先看提问里的关键词。");
    expect(result.answer.content).toBe(ANSWER);
  });

  it("只有 reasoning 字段时同样归一化", async () => {
    const { transport } = recordTransport(() =>
      scriptedSSE([
        sseData(reasoningChunk({ reasoning: REASONING })),
        sseData(answerChunk(ANSWER)),
        DONE,
      ]),
    );

    const result = await runAsk({ transport, question: QUESTION });

    expect(reasoningContentOf(result)).toBe(REASONING);
    expect(result.answer.content).toBe(ANSWER);
  });

  it("同流先出现 reasoning_content 时锁定该字段，后来的 reasoning 不追加", async () => {
    const { transport } = recordTransport(() =>
      scriptedSSE([
        sseData(reasoningChunk({ reasoning_content: "只这一份" })),
        sseData(reasoningChunk({ reasoning: "另一份不应出现" })),
        sseData(reasoningChunk({ reasoning_content: "思考过程。" })),
        sseData(answerChunk(ANSWER)),
        DONE,
      ]),
    );

    const result = await runAsk({ transport, question: QUESTION });

    expect(reasoningContentOf(result)).toBe("只这一份思考过程。");
    expect(result.answer.content).toBe(ANSWER);
  });

  it("同流先出现 reasoning 时锁定该字段，后来的 reasoning_content 不追加", async () => {
    const { transport } = recordTransport(() =>
      scriptedSSE([
        sseData(reasoningChunk({ reasoning: "锁定我" })),
        sseData(reasoningChunk({ reasoning_content: "不应出现" })),
        sseData(answerChunk(ANSWER)),
        DONE,
      ]),
    );

    const result = await runAsk({ transport, question: QUESTION });

    expect(reasoningContentOf(result)).toBe("锁定我");
  });

  it("首个字段为空串时继续探测下一个非空字段", async () => {
    const { transport } = recordTransport(() =>
      scriptedSSE([
        sseData(reasoningChunk({ reasoning_content: "" })),
        sseData(reasoningChunk({ reasoning: "由 reasoning 提供" })),
        sseData(answerChunk(ANSWER)),
        DONE,
      ]),
    );

    const result = await runAsk({ transport, question: QUESTION });

    expect(reasoningContentOf(result)).toBe("由 reasoning 提供");
  });

  it("模型没有返回思考过程时不产生空的思考过程内容", async () => {
    const { transport } = recordTransport(() =>
      scriptedSSE([sseData(answerChunk(ANSWER)), DONE]),
    );

    const result = await runAsk({ transport, question: QUESTION });

    expect(result.answer.content).toBe(ANSWER);
    expect("reasoning" in result.answer).toBe(false);
  });
});

describe("S1-3 / 1-6 思考过程不回放", () => {
  it("后续请求的 assistant 历史只带正文，不带思考过程", async () => {
    const { transport, requests } = recordTransport(() =>
      scriptedSSE([sseData(answerChunk(ANSWER)), DONE]),
    );

    await runAsk({ transport, conversation: priorConversation });

    const messages = requests[0].body.messages as Array<{
      role: string;
      content: unknown;
    }>;
    const assistant = messages.filter(
      (message) => message.role === "assistant",
    );
    expect(assistant).toHaveLength(1);
    expect(assistant[0].content).toBe("上一轮的回答正文。");
    expect(JSON.stringify(messages)).not.toContain("上一轮的思考过程");
  });

  it("关闭显示思考过程时请求不变，思考过程仍随回答保存", async () => {
    const { transport, requests } = recordTransport(() =>
      scriptedSSE([
        sseData(reasoningChunk({ reasoning_content: REASONING })),
        sseData(answerChunk(ANSWER)),
        DONE,
      ]),
    );
    const showReasoningOff = { ...defaultModel, showReasoning: false };

    const result = await runAsk({
      transport,
      question: QUESTION,
      model: showReasoningOff,
    });

    expect(reasoningContentOf(result)).toBe(REASONING);
    expect(result.answer.content).toBe(ANSWER);
    expect(JSON.stringify(requests[0].body)).not.toContain("showReasoning");
    expect(requests[0].body.stream_options).toEqual({ include_usage: true });
  });
});
