import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { projectForPersist } from "../../src/modules/conversation/service";
import type {
  Conversation,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  emptyConversationDocument,
  loadConversationDocument,
  writeConversationDocument,
} from "../../src/modules/conversation/store";
import {
  hostStorage,
  installHostStorage,
} from "../../src/modules/storage/hostStorage";
import {
  answerChunk,
  DONE,
  defaultModel,
  recordTransport,
  runAsk,
  scriptedSSE,
  sseData,
} from "./harness";
import { createMemoryHostStorage } from "./hostStorage";

const KEY = "KEY00011";

function answered() {
  return recordTransport(() => scriptedSSE([sseData(answerChunk("好")), DONE]));
}

async function persistAndReload(
  conversation: Conversation,
): Promise<QuestionTurn | undefined> {
  await writeConversationDocument(
    KEY,
    projectForPersist({
      ...emptyConversationDocument(1),
      activeConversationId: conversation.id,
      conversations: [conversation],
    }),
  );
  const loaded = await loadConversationDocument(KEY);
  const turn = loaded.document?.conversations[0].turns[0];
  return turn?.kind === "question" ? turn : undefined;
}

describe("S1-1 每轮提问记录所用思考强度", () => {
  beforeEach(() => {
    installHostStorage(createMemoryHostStorage());
  });

  afterEach(() => {
    installHostStorage(null);
  });

  it("选中档位时请求体的 reasoning_effort 与本轮记录同值，落盘重载后仍在", async () => {
    const recorded = answered();
    const { conversation, question } = await runAsk({
      transport: recorded.transport,
      model: { ...defaultModel, reasoningEffort: "high" },
    });

    expect(recorded.requests[0].body.reasoning_effort).toBe("high");
    expect(question.reasoningEffort).toBe("high");

    const reloaded = await persistAndReload(conversation);
    expect(reloaded?.reasoningEffort).toBe("high");
  });

  it("未设置时请求体不发 reasoning_effort，本轮记录与落盘文件里都没有这个键", async () => {
    const recorded = answered();
    const { conversation, question } = await runAsk({
      transport: recorded.transport,
    });

    expect("reasoning_effort" in recorded.requests[0].body).toBe(false);
    expect("reasoningEffort" in question).toBe(false);

    const reloaded = await persistAndReload(conversation);
    expect(reloaded).toBeDefined();
    expect("reasoningEffort" in reloaded!).toBe(false);
    const raw = await hostStorage().readUTF8(conversationFilePath(KEY));
    expect(raw).not.toContain("reasoningEffort");
  });

  it("关闭思考的 none 也是一档，原样记录；空字符串等同于未设置", async () => {
    const off = await runAsk({
      transport: answered().transport,
      model: { ...defaultModel, reasoningEffort: "none" },
    });
    expect(off.question.reasoningEffort).toBe("none");

    const blank = await runAsk({
      transport: answered().transport,
      model: { ...defaultModel, reasoningEffort: "" },
    });
    expect("reasoningEffort" in blank.question).toBe(false);
  });
});
