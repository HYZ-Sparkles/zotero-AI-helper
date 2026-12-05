import { describe, expect, it } from "vitest";
import type { QuestionTurn } from "../../src/modules/conversation/schema";
import { emptyDraft } from "../../src/modules/draft/draft";
import { PROFILES_SCHEMA_VERSION } from "../../src/modules/profiles/schema";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import { deriveSidebarState } from "../../src/modules/ui/state";
import {
  DONE,
  answerChunk,
  defaultModel,
  defaultProfile,
  emptyConversation,
  recordTransport,
  runAsk,
  scriptedSSE,
  sseData,
} from "./harness";

const profiles: ProfilesDocument = {
  schemaVersion: PROFILES_SCHEMA_VERSION,
  profiles: [defaultProfile],
  models: { [defaultProfile.id]: [defaultModel] },
};

const streamingQuestion: QuestionTurn = {
  kind: "question",
  id: "question-streaming",
  text: "这一轮的提问",
  createdAt: 1,
  material: { imageHashes: [], carryFullText: false },
  profileId: defaultProfile.id,
  modelId: defaultModel.id,
};

describe("流式中的提问排在回答之前", () => {
  it("streamingQuestion 先于 streamingAnswer 进入对话区", () => {
    const state = deriveSidebarState({
      conversation: emptyConversation(),
      profiles,
      draft: emptyDraft(),
      streaming: true,
      notice: null,
      streamingAnswer: {
        content: "正在生成的回答",
        reasoning: "正在生成的思考过程",
      },
      streamingQuestion,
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
      id: "streaming-answer",
      reasoning: { state: "streaming" },
    });
  });

  it("ask 在请求发出前回调 onQuestion，交出的就是这一轮的提问", async () => {
    const { transport, requests } = recordTransport(() =>
      scriptedSSE([sseData(answerChunk("回答")), DONE]),
    );
    const seen: Array<{ requests: number; id: string }> = [];

    const result = await runAsk({
      transport,
      onQuestion: (turn) =>
        seen.push({ requests: requests.length, id: turn.id }),
    });

    expect(seen).toEqual([{ requests: 0, id: result.question.id }]);
    expect(requests[0]?.body.stream, "首个请求是这次提问的流式请求").toBe(true);
  });
});
