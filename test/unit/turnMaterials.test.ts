import { describe, expect, it } from "vitest";
import type {
  AnswerTurn,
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

function turnsOf(turns: Turn[]) {
  return deriveSidebarState({
    conversation: emptyConversation({ turns }),
    profiles,
    draft: emptyDraft(),
    notice: null,
    unknownCommand: null,
    images: {},
  }).turns;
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
