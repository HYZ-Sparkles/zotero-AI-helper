import { describe, expect, it } from "vitest";
import type {
  AnswerTurn,
  QuestionTurn,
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

const question: QuestionTurn = {
  kind: "question",
  id: "question-streaming",
  text: "这一轮的提问",
  createdAt: 1,
  material: { imageHashes: [], carryFullText: false },
  profileId: defaultProfile.id,
  modelId: defaultModel.id,
};

const answer: AnswerTurn = {
  kind: "answer",
  id: "answer-streaming",
  content: "正在生成的回答",
  reasoning: "正在生成的思考过程",
  status: "streaming",
};

describe("流式中的一轮在对话区里按对话顺序渲染", () => {
  it("提问块排在流式回答之前，回答的思考过程按流式中渲染", () => {
    const state = deriveSidebarState({
      conversation: emptyConversation({ turns: [question, answer] }),
      profiles,
      draft: emptyDraft(),
      notice: null,
      unknownCommand: null,
      images: {},
    });

    expect(state.turns.map((turn) => turn.kind)).toEqual([
      "question",
      "answer",
    ]);
    expect(state.turns[0]).toMatchObject({
      id: "question-streaming",
      text: "这一轮的提问",
    });
    expect(state.turns[1]).toMatchObject({
      id: "answer-streaming",
      content: "正在生成的回答",
      status: "streaming",
      reasoning: { state: "streaming" },
    });
  });

  it("停止的半截回答的思考过程按已停止渲染", () => {
    const state = deriveSidebarState({
      conversation: emptyConversation({
        turns: [question, { ...answer, status: "stopped" }],
      }),
      profiles,
      draft: emptyDraft(),
      notice: null,
      unknownCommand: null,
      images: {},
    });

    expect(state.turns[1]).toMatchObject({ reasoning: { state: "stopped" } });
  });
});
