import { describe, expect, it } from "vitest";
import type {
  AnswerTurn,
  FullTextEntry,
  QuestionTurn,
  Turn,
} from "../../src/modules/conversation/schema";
import { emptyDraft } from "../../src/modules/draft/draft";
import type {
  Model,
  ProfilesDocument,
} from "../../src/modules/profiles/schema";
import { PROFILES_SCHEMA_VERSION } from "../../src/modules/profiles/schema";
import type { SidebarState } from "../../src/modules/ui/state";
import { deriveSidebarState } from "../../src/modules/ui/state";
import { threadStructure } from "../../src/modules/ui/threadStructure";
import { defaultModel, defaultProfile, emptyConversation } from "./harness";

const FULL_TEXT_HASH = "hash-fulltext";
const FULL_TEXT =
  "第 1 页\n注意力机制最早由机器翻译任务引入。\n\n第 2 页\n随后扩展到视觉任务。";

function questionTurn(overrides: Partial<QuestionTurn> = {}): QuestionTurn {
  return {
    kind: "question",
    id: "question-1",
    text: "这篇文献的结论是什么？",
    createdAt: 1,
    material: { imageHashes: [], carryFullText: false },
    profileId: defaultProfile.id,
    modelId: defaultModel.id,
    ...overrides,
  };
}

function answerTurn(overrides: Partial<AnswerTurn> = {}): AnswerTurn {
  return {
    kind: "answer",
    id: "answer-1",
    content: "半截回答",
    status: "streaming",
    ...overrides,
  };
}

function stateOf(
  turns: Turn[],
  options: {
    model?: Model;
    fullTexts?: Record<string, FullTextEntry>;
    conversationId?: string;
  } = {},
): SidebarState {
  const profiles: ProfilesDocument = {
    schemaVersion: PROFILES_SCHEMA_VERSION,
    profiles: [defaultProfile],
    models: { [defaultProfile.id]: [options.model ?? defaultModel] },
  };
  return deriveSidebarState({
    conversation: emptyConversation({
      id: options.conversationId ?? "conversation-1",
      turns,
    }),
    profiles,
    draft: emptyDraft(),
    notice: null,
    unknownCommand: null,
    images: {},
    fullTexts: options.fullTexts ?? {},
  });
}

function structureOf(
  turns: Turn[],
  options: Parameters<typeof stateOf>[1] = {},
): string {
  return threadStructure(stateOf(turns, options));
}

function fullTexts(): Record<string, FullTextEntry> {
  return {
    [FULL_TEXT_HASH]: {
      hash: FULL_TEXT_HASH,
      text: FULL_TEXT,
      referenceCount: 1,
    },
  };
}

describe("对话区的结构签名", () => {
  it("正文与思考正文增长不改变签名", () => {
    const before = structureOf([
      questionTurn(),
      answerTurn({ content: "半截", reasoning: "先看摘要" }),
    ]);
    const after = structureOf([
      questionTurn(),
      answerTurn({
        content: "半截回答又长了一截",
        reasoning: "先看摘要，再给出一句话结论。",
      }),
    ]);

    expect(after, "正文增长改变了结构签名，流式片段会走全量重建").to.equal(
      before,
    );
  });

  it("轮数变化改变签名", () => {
    const one = structureOf([questionTurn(), answerTurn()]);
    const two = structureOf([
      questionTurn(),
      answerTurn(),
      questionTurn({ id: "question-2", text: "还有呢？" }),
      answerTurn({ id: "answer-2" }),
    ]);

    expect(two, "轮数变了签名没变").to.not.equal(one);
  });

  it("某轮从流式中变为完成改变签名", () => {
    const streaming = structureOf([questionTurn(), answerTurn()]);
    const done = structureOf([questionTurn(), answerTurn({ status: "ok" })]);

    expect(done, "流式→完成的签名没变，流式光标不会被换掉").to.not.equal(
      streaming,
    );
  });

  it("某轮从流式中变为已停止改变签名", () => {
    const streaming = structureOf([questionTurn(), answerTurn()]);
    const stopped = structureOf([
      questionTurn(),
      answerTurn({ status: "stopped", errorText: "连接断开" }),
    ]);

    expect(stopped, "流式→已停止的签名没变，页脚不会出现").to.not.equal(
      streaming,
    );
  });

  it("选中文字条出现或消失改变签名", () => {
    const plain = structureOf([questionTurn(), answerTurn()]);
    const withSelection = structureOf([
      questionTurn({
        material: {
          imageHashes: [],
          carryFullText: false,
          selection: {
            text: "注意力机制是一种加权求和方法。",
            pageNumbers: [3],
          },
        },
      }),
      answerTurn(),
    ]);

    expect(withSelection, "选中文字条出现后签名没变").to.not.equal(plain);
  });

  it("携带全文条出现或消失改变签名", () => {
    const question = questionTurn({
      material: {
        imageHashes: [],
        carryFullText: true,
        fullTextHash: FULL_TEXT_HASH,
      },
    });
    const released = structureOf([question, answerTurn()]);
    const present = structureOf([question, answerTurn()], {
      fullTexts: fullTexts(),
    });

    expect(present, "携带全文条出现后签名没变").to.not.equal(released);
  });

  it("显示思考过程的开关变化改变签名", () => {
    const turns = [questionTurn(), answerTurn({ reasoning: "先看摘要" })];
    const shown = structureOf(turns, { model: defaultModel });
    const hidden = structureOf(turns, {
      model: { ...defaultModel, showReasoning: false },
    });

    expect(hidden, "关闭显示思考过程后签名没变").to.not.equal(shown);
  });

  it("流式光标的开关变化改变签名", () => {
    const settled = stateOf([questionTurn(), answerTurn({ status: "ok" })]);
    const withCaret = {
      ...settled,
      composer: { ...settled.composer, streaming: true },
    };

    expect(
      threadStructure(withCaret),
      "流式光标开关变化没进签名，光标不会被补回或撤掉",
    ).to.not.equal(threadStructure(settled));
  });

  it("切换对话改变签名", () => {
    const first = structureOf([questionTurn(), answerTurn()], {
      conversationId: "conversation-1",
    });
    const second = structureOf([questionTurn(), answerTurn()], {
      conversationId: "conversation-2",
    });

    expect(second, "换了对话签名没变").to.not.equal(first);
  });
});
