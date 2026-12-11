import { describe, expect, it } from "vitest";
import type {
  AnswerTurn,
  FullTextEntry,
  QuestionTurn,
  Turn,
} from "../../src/modules/conversation/schema";
import { emptyDraft } from "../../src/modules/draft/draft";
import { PROFILES_SCHEMA_VERSION } from "../../src/modules/profiles/schema";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import { deriveSidebarState } from "../../src/modules/ui/state";
import { defaultModel, defaultProfile, emptyConversation } from "./harness";

const profiles: ProfilesDocument = {
  schemaVersion: PROFILES_SCHEMA_VERSION,
  profiles: [defaultProfile],
  models: { [defaultProfile.id]: [defaultModel] },
};

function questionTurn(overrides: Partial<QuestionTurn> = {}): QuestionTurn {
  return {
    kind: "question",
    id: "question-1",
    text: "这段说的什么？",
    createdAt: 1,
    material: {
      imageHashes: [],
      carryFullText: true,
      selection: { text: "注意力机制是一种加权求和方法。", pageNumbers: [3] },
    },
    profileId: defaultProfile.id,
    modelId: defaultModel.id,
    ...overrides,
  };
}

function answerTurn(overrides: Partial<AnswerTurn> = {}): AnswerTurn {
  return {
    kind: "answer",
    id: "answer-1",
    content: "这段讲的是加权求和。",
    status: "ok",
    ...overrides,
  };
}

function turnsOf(turns: Turn[], fullTexts: Record<string, FullTextEntry> = {}) {
  return deriveSidebarState({
    conversation: emptyConversation({ turns }),
    profiles,
    draft: emptyDraft(),
    notice: null,
    unknownCommand: null,
    images: {},
    fullTexts,
  }).turns;
}

const FULL_TEXT_HASH = "hash-fulltext";
const FULL_TEXT =
  "第 1 页\n注意力机制最早由机器翻译任务引入。\n\n第 2 页\n随后扩展到视觉任务。";

function fullTextQuestion(): QuestionTurn {
  return questionTurn({
    material: {
      imageHashes: [],
      carryFullText: true,
      fullTextHash: FULL_TEXT_HASH,
    },
  });
}

function fullTextEntry(text: string): FullTextEntry {
  return { hash: FULL_TEXT_HASH, text, referenceCount: 1 };
}

describe("材料挂在回答支上，提问支只留正文与图片", () => {
  it("回答支取紧邻它前面那一轮提问的选中文字与携带全文", () => {
    const [question, answer] = turnsOf([questionTurn(), answerTurn()]);

    expect(question).toEqual({
      kind: "question",
      id: "question-1",
      text: "这段说的什么？",
      images: [],
    });
    expect(answer).toMatchObject({
      kind: "answer",
      selection: {
        text: "注意力机制是一种加权求和方法。",
        pageNumbers: [3],
      },
      carryFullText: true,
    });
  });

  it("没有选中文字、没携带全文的提问，回答支的材料为空", () => {
    const question = questionTurn({
      material: { imageHashes: [], carryFullText: false },
    });

    const [, answer] = turnsOf([question, answerTurn()]);

    expect(answer).toMatchObject({ selection: null, carryFullText: false });
  });

  it("孤儿回答（前面没有提问）不带材料", () => {
    const [answer] = turnsOf([answerTurn()]);

    expect(answer).toMatchObject({
      kind: "answer",
      selection: null,
      carryFullText: false,
    });
  });

  it("回答支按该轮记下的全文指纹取回该轮注入的全文原文", () => {
    const [, answer] = turnsOf([fullTextQuestion(), answerTurn()], {
      [FULL_TEXT_HASH]: fullTextEntry(FULL_TEXT),
    });

    expect(answer).toMatchObject({
      fullText: { hash: FULL_TEXT_HASH, text: FULL_TEXT },
    });
  });

  it("全文指纹指向的条目已被释放时，回答支不带全文", () => {
    const [, answer] = turnsOf([fullTextQuestion(), answerTurn()]);

    expect(answer).toMatchObject({ fullText: null });
  });

  it("没开携带全文的轮次不带全文", () => {
    const question = questionTurn({
      material: { imageHashes: [], carryFullText: false },
    });

    const [, answer] = turnsOf([question, answerTurn()], {
      [FULL_TEXT_HASH]: fullTextEntry(FULL_TEXT),
    });

    expect(answer).toMatchObject({ fullText: null });
  });

  it("材料只配对紧邻的下一轮回答，不传给更后面的回答", () => {
    const [, first, second] = turnsOf([
      questionTurn(),
      answerTurn(),
      answerTurn({ id: "answer-2" }),
    ]);

    expect(first).toMatchObject({ carryFullText: true });
    expect(second).toMatchObject({ selection: null, carryFullText: false });
  });
});
