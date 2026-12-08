import { describe, expect, it } from "vitest";
import {
  newConversation,
  rename,
  switchActive,
  trashConversation,
} from "../../src/modules/conversation/service";
import { CONVERSATION_SCHEMA_VERSION } from "../../src/modules/conversation/schema";
import type {
  AnswerTurn,
  Conversation,
  ConversationDocument,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import {
  createModel,
  createProfile,
  defaultModelOf,
  emptyProfilesDocument,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import {
  answerChunk,
  DONE,
  defaultModel,
  defaultProfile,
  emptyConversation,
  runAsk,
  scriptedSSE,
  sseData,
} from "./harness";

const NOW = 1_700_000_100_000;

function question(text: string): QuestionTurn {
  return {
    kind: "question",
    id: `question-${text}`,
    text,
    createdAt: NOW,
    material: { imageHashes: [], carryFullText: false },
    profileId: defaultProfile.id,
    modelId: defaultModel.id,
  };
}

function answer(content = "回答"): AnswerTurn {
  return { kind: "answer", id: `answer-${content}`, content, status: "ok" };
}

function askedConversation(
  overrides: Partial<Conversation> = {},
): Conversation {
  return emptyConversation({
    id: "conversation-asked",
    title: "已提问的对话",
    titleSource: "temp",
    updatedAt: NOW,
    turns: [question("第一问"), answer()],
    ...overrides,
  });
}

function documentWith(
  conversations: Conversation[],
  activeConversationId: string,
): ConversationDocument {
  return {
    schemaVersion: CONVERSATION_SCHEMA_VERSION,
    libraryID: 1,
    activeConversationId,
    conversations,
  };
}

const alpha = createProfile({ name: "配置甲" });
const beta = createProfile({ name: "配置乙" });
const alphaDefault = createModel({ modelName: "alpha-default" });
const alphaTurbo = createModel({ modelName: "alpha-turbo" });
const betaDefault = createModel({ modelName: "beta-default" });

const alphaId = alpha.id;
const betaId = beta.id;
const alphaDefaultId = alphaDefault.id;
const alphaTurboId = alphaTurbo.id;
const betaDefaultId = betaDefault.id;

const profiles: ProfilesDocument = (() => {
  let document = upsertProfile(emptyProfilesDocument(), alpha);
  document = upsertProfile(document, beta);
  document = upsertModel(document, alphaId, alphaDefault);
  document = upsertModel(document, alphaId, alphaTurbo);
  document = upsertModel(document, betaId, betaDefault);
  return document;
})();

function conversationWithMemory(
  overrides: Partial<Conversation> = {},
): Conversation {
  return askedConversation({ ...overrides });
}

function conversationOf(
  document: ConversationDocument,
  conversationId: string,
): Conversation {
  const conversation = document.conversations.find(
    (item) => item.id === conversationId,
  );
  if (!conversation) {
    throw new Error(`对话不存在：${conversationId}`);
  }
  return conversation;
}

describe("S2-6.1 / 6.2 新建对话", () => {
  it("从已提问的对话新建：旧对话保留，新对话为空且取当前配置与模型", () => {
    const asked = askedConversation();
    const document = documentWith([asked], asked.id);

    const result = newConversation({
      document,
      conversation: asked,
      profileId: defaultProfile.id,
      modelId: defaultModel.id,
      now: () => NOW + 1,
    });

    expect(result.created).toBe(true);
    expect(conversationOf(result.document, asked.id)).toEqual(asked);
    expect(result.conversation.turns).toEqual([]);
    expect(result.conversation.title).toBe("新对话");
    expect(result.conversation.titleSource).toBe("temp");
    expect(result.conversation.currentProfileId).toBe(defaultProfile.id);
    expect(result.conversation.modelByProfile).toEqual({
      [defaultProfile.id]: defaultModel.id,
    });
    expect(result.conversation.id).not.toBe(asked.id);
    expect(result.document.activeConversationId).toBe(result.conversation.id);
    expect(conversationOf(result.document, result.conversation.id)).toEqual(
      result.conversation,
    );
  });

  it("当前对话为空时无操作", () => {
    const empty = emptyConversation({ id: "conversation-empty" });
    const document = documentWith([empty], empty.id);

    const result = newConversation({
      document,
      conversation: empty,
      profileId: defaultProfile.id,
      modelId: defaultModel.id,
      now: () => NOW + 1,
    });

    expect(result.created).toBe(false);
    expect(result.conversation).toBe(empty);
    expect(result.document).toBe(document);
  });
});

describe("S2-6.3 手动重命名", () => {
  it("写入 manual 来源并更新时间；首尾空白被裁掉", () => {
    const asked = askedConversation({ title: "临时标题", titleSource: "temp" });
    const document = documentWith([asked], asked.id);

    const next = rename({
      document,
      conversationId: asked.id,
      title: "  注意力机制综述  ",
      now: () => NOW + 5,
    });

    const renamed = next.conversations[0]!;
    expect(renamed.title).toBe("注意力机制综述");
    expect(renamed.titleSource).toBe("manual");
    expect(renamed.updatedAt).toBe(NOW + 5);
    expect(asked.title).toBe("临时标题");
  });

  it("空标题不生效", () => {
    const asked = askedConversation();
    const document = documentWith([asked], asked.id);

    const next = rename({
      document,
      conversationId: asked.id,
      title: "   ",
      now: () => NOW + 5,
    });

    expect(next).toBe(document);
  });
});

describe("S2-6.3 切换对话与模型记忆", () => {
  it("切回用过的配置恢复当时模型，并指向该对话", () => {
    const memory = conversationWithMemory({
      id: "conversation-memory",
      currentProfileId: alphaId,
      modelByProfile: { [alphaId]: alphaTurboId },
    });
    const other = askedConversation({
      id: "conversation-other",
      updatedAt: NOW,
    });
    const document = documentWith([other, memory], other.id);

    const next = switchActive({
      document,
      profiles,
      conversationId: memory.id,
      lastProfileId: alphaId,
    });

    const switched = conversationOf(next, memory.id);
    expect(next.activeConversationId).toBe(memory.id);
    expect(switched.currentProfileId).toBe(alphaId);
    expect(switched.modelByProfile[alphaId]).toBe(alphaTurboId);
  });

  it("没用过的配置使用该配置默认模型", () => {
    const memory = conversationWithMemory({
      id: "conversation-new-profile",
      currentProfileId: betaId,
      modelByProfile: {},
    });
    const document = documentWith([memory], memory.id);

    const next = switchActive({
      document,
      profiles,
      conversationId: memory.id,
      lastProfileId: alphaId,
    });

    const switched = conversationOf(next, memory.id);
    expect(switched.currentProfileId).toBe(betaId);
    expect(switched.modelByProfile[betaId]).toBe(betaDefaultId);
  });

  it("改默认模型不改写对话记住的模型", () => {
    const memory = conversationWithMemory({
      id: "conversation-remembered",
      currentProfileId: alphaId,
      modelByProfile: { [alphaId]: alphaDefaultId },
    });
    const document = documentWith([memory], memory.id);
    const changedDefault = setDefaultModel(profiles, alphaId, alphaTurboId);
    expect(defaultModelOf(changedDefault, alphaId)?.id).toBe(alphaTurboId);

    const next = switchActive({
      document,
      profiles: changedDefault,
      conversationId: memory.id,
      lastProfileId: alphaId,
    });

    const switched = conversationOf(next, memory.id);
    expect(switched.currentProfileId).toBe(alphaId);
    expect(switched.modelByProfile[alphaId]).toBe(alphaDefaultId);
  });

  it("对话没记住该配置的模型时，改默认模型后解析到新默认", () => {
    const memory = conversationWithMemory({
      id: "conversation-no-memory",
      currentProfileId: alphaId,
      modelByProfile: {},
    });
    const document = documentWith([memory], memory.id);
    const changedDefault = setDefaultModel(profiles, alphaId, alphaTurboId);

    const next = switchActive({
      document,
      profiles: changedDefault,
      conversationId: memory.id,
      lastProfileId: alphaId,
    });

    const switched = conversationOf(next, memory.id);
    expect(switched.currentProfileId).toBe(alphaId);
    expect(switched.modelByProfile[alphaId]).toBe(alphaTurboId);
  });

  it("记住的配置被删除时丢弃映射并回退到全局上次配置", () => {
    const memory = conversationWithMemory({
      id: "conversation-gone",
      currentProfileId: "profile-gone",
      modelByProfile: { [alphaId]: alphaTurboId, "profile-gone": "model-gone" },
    });
    const document = documentWith([memory], memory.id);

    const next = switchActive({
      document,
      profiles,
      conversationId: memory.id,
      lastProfileId: betaId,
    });

    const switched = conversationOf(next, memory.id);
    expect(switched.currentProfileId).toBe(betaId);
    expect(switched.modelByProfile["profile-gone"]).toBeUndefined();
    expect(switched.modelByProfile[alphaId]).toBe(alphaTurboId);
    expect(switched.modelByProfile[betaId]).toBe(betaDefaultId);
  });

  it("记住的模型被删除时回退到该配置默认模型", () => {
    const memory = conversationWithMemory({
      id: "conversation-model-gone",
      currentProfileId: alphaId,
      modelByProfile: { [alphaId]: "model-gone" },
    });
    const document = documentWith([memory], memory.id);

    const next = switchActive({
      document,
      profiles,
      conversationId: memory.id,
      lastProfileId: alphaId,
    });

    expect(conversationOf(next, memory.id).modelByProfile[alphaId]).toBe(
      alphaDefaultId,
    );
  });

  it("没有可用配置时清空当前配置并丢弃失效映射", () => {
    const memory = conversationWithMemory({
      id: "conversation-no-profile",
      currentProfileId: alphaId,
      modelByProfile: { [alphaId]: alphaTurboId },
    });
    const document = documentWith([memory], memory.id);

    const next = switchActive({
      document,
      profiles: emptyProfilesDocument(),
      conversationId: memory.id,
      lastProfileId: "",
    });

    const switched = conversationOf(next, memory.id);
    expect(switched.currentProfileId).toBe("");
    expect(switched.modelByProfile).toEqual({});
  });

  it("不存在的对话不改变文档", () => {
    const document = documentWith([askedConversation()], "conversation-asked");
    const next = switchActive({
      document,
      profiles,
      conversationId: "conversation-missing",
      lastProfileId: alphaId,
    });

    expect(next).toBe(document);
  });

  it("提问后记录当前配置与模型映射", async () => {
    const conversation = conversationWithMemory({
      id: "conversation-ask",
      currentProfileId: alphaId,
      modelByProfile: { [alphaId]: alphaTurboId },
    });

    const result = await runAsk({
      conversation,
      profile: profiles.profiles[1]!,
      model: profiles.models[betaId]![0]!,
      transport: async () => scriptedSSE([sseData(answerChunk("回答")), DONE]),
    });

    expect(result.conversation.currentProfileId).toBe(betaId);
    expect(result.conversation.modelByProfile[betaId]).toBe(betaDefaultId);
    expect(result.conversation.modelByProfile[alphaId]).toBe(alphaTurboId);
  });
});

describe("S2-6.4 移入回收站", () => {
  it("只写删除时间并隐藏，当前对话不变", () => {
    const current = askedConversation({ id: "conversation-current" });
    const older = askedConversation({
      id: "conversation-older",
      updatedAt: NOW - 1000,
    });
    const document = documentWith([current, older], current.id);

    const next = trashConversation({
      document,
      conversationId: older.id,
      profileId: defaultProfile.id,
      modelId: defaultModel.id,
      now: () => NOW + 9,
    });

    expect(conversationOf(next, older.id).deletedAt).toBe(NOW + 9);
    expect(next.activeConversationId).toBe(current.id);
    expect(next.conversations).toHaveLength(2);
  });

  it("当前对话被删后切到最近更新的未删对话", () => {
    const current = askedConversation({ id: "conversation-current" });
    const recent = askedConversation({
      id: "conversation-recent",
      updatedAt: NOW - 10,
    });
    const older = askedConversation({
      id: "conversation-older",
      updatedAt: NOW - 1000,
    });
    const document = documentWith([current, older, recent], current.id);

    const next = trashConversation({
      document,
      conversationId: current.id,
      profileId: defaultProfile.id,
      modelId: defaultModel.id,
      now: () => NOW + 9,
    });

    expect(next.activeConversationId).toBe(recent.id);
  });

  it("没有其他对话时新建空对话", () => {
    const current = askedConversation({ id: "conversation-current" });
    const document = documentWith([current], current.id);

    const next = trashConversation({
      document,
      conversationId: current.id,
      profileId: alphaId,
      modelId: alphaTurboId,
      now: () => NOW + 9,
    });

    const active = conversationOf(next, next.activeConversationId);
    expect(active.turns).toEqual([]);
    expect(active.title).toBe("新对话");
    expect(active.currentProfileId).toBe(alphaId);
    expect(active.modelByProfile).toEqual({ [alphaId]: alphaTurboId });
  });

  it("已删除的对话再次删除不改变文档", () => {
    const trashed = askedConversation({
      id: "conversation-trashed",
      deletedAt: NOW,
    });
    const document = documentWith([trashed], trashed.id);

    const next = trashConversation({
      document,
      conversationId: trashed.id,
      profileId: defaultProfile.id,
      modelId: defaultModel.id,
      now: () => NOW + 9,
    });

    expect(next).toBe(document);
  });
});
