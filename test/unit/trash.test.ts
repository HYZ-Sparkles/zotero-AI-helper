import { describe, expect, it } from "vitest";
import {
  CONVERSATION_SCHEMA_VERSION,
  type Conversation,
  type ConversationDocument,
  type FullTextEntry,
  type ImageEntry,
  type QuestionTurn,
} from "../../src/modules/conversation/schema";
import {
  TRASH_RETENTION_DAYS,
  pruneExpiredConversations,
  purgeConversation,
  restoreConversation,
  trashExpiresAt,
  trashExpiryLabel,
  trashedConversations,
} from "../../src/modules/conversation/trash";
import { defaultModel, defaultProfile, emptyConversation } from "./harness";

const NOW = 1_700_000_000_000;
const DAY = 24 * 60 * 60 * 1000;

function question(
  id: string,
  options: { imageHashes?: string[]; fullTextHash?: string } = {},
): QuestionTurn {
  const material: QuestionTurn["material"] = {
    imageHashes: options.imageHashes ?? [],
    carryFullText: !!options.fullTextHash,
  };
  if (options.fullTextHash) {
    material.fullTextHash = options.fullTextHash;
  }
  return {
    kind: "question",
    id,
    text: "什么是注意力机制？",
    createdAt: NOW,
    material,
    profileId: defaultProfile.id,
    modelId: defaultModel.id,
  };
}

function imageEntry(hash: string, referenceCount: number): ImageEntry {
  return {
    hash,
    mimeType: "image/png",
    width: 64,
    height: 64,
    byteLength: 128,
    referenceCount,
  };
}

function fullTextEntry(hash: string, referenceCount: number): FullTextEntry {
  return { hash, text: `第 1 页\n${hash}`, referenceCount };
}

function documentWith(
  conversations: Conversation[],
  extra: Partial<ConversationDocument> = {},
): ConversationDocument {
  return {
    schemaVersion: CONVERSATION_SCHEMA_VERSION,
    libraryID: 1,
    activeConversationId: conversations[0]?.id ?? "",
    conversations,
    ...extra,
  };
}

describe("S2-6.5 回收站视图", () => {
  it("只呈现已删除的对话，最近删除的排在最前", () => {
    const document = documentWith([
      emptyConversation({ id: "kept", updatedAt: 300 }),
      emptyConversation({ id: "older", deletedAt: NOW - 5 * DAY }),
      emptyConversation({ id: "newer", deletedAt: NOW - DAY }),
    ]);

    expect(trashedConversations(document).map((item) => item.id)).toEqual([
      "newer",
      "older",
    ]);
  });

  it("到期时间按删除时间后 30 天计算，并给出可读的剩余天数", () => {
    expect(TRASH_RETENTION_DAYS).toBe(30);
    expect(trashExpiresAt(NOW)).toBe(NOW + 30 * DAY);
    expect(trashExpiryLabel(NOW, NOW)).toBe("还有 30 天到期");
    expect(trashExpiryLabel(NOW, NOW - 29 * DAY)).toBe("还有 1 天到期");
    expect(trashExpiryLabel(NOW, NOW - 30 * DAY)).toBe("已到期，将自动清理");
  });
});

describe("S2-6.5 恢复对话", () => {
  it("清除删除时间，内容与模型记忆原样保留", () => {
    const trashed = emptyConversation({
      id: "conversation-1",
      title: "注意力机制",
      deletedAt: NOW - 3 * DAY,
      turns: [question("question-1")],
    });
    const next = restoreConversation({
      document: documentWith([trashed]),
      conversationId: trashed.id,
    });

    expect(next.conversations[0].deletedAt).toBeUndefined();
    expect(next.conversations[0]).toEqual({
      ...trashed,
      deletedAt: undefined,
    });
    expect(next.conversations[0].turns).toEqual(trashed.turns);
  });

  it("未删除或未知的对话不改动文档", () => {
    const document = documentWith([emptyConversation({ id: "live" })]);
    expect(restoreConversation({ document, conversationId: "live" })).toBe(
      document,
    );
    expect(restoreConversation({ document, conversationId: "missing" })).toBe(
      document,
    );
  });
});

describe("S2-6.6 彻底删除对话", () => {
  it("按提问次数减少图片与全文引用，只有归零的资产被清理", () => {
    const trashed = emptyConversation({
      id: "gone",
      deletedAt: NOW - DAY,
      turns: [
        question("question-1", {
          imageHashes: ["shared", "unique"],
          fullTextHash: "shared-text",
        }),
        question("question-2", {
          imageHashes: ["shared"],
          fullTextHash: "shared-text",
        }),
      ],
    });
    const survivor = emptyConversation({
      id: "kept",
      turns: [question("question-3", { imageHashes: ["shared"] })],
    });
    const document = documentWith([trashed, survivor], {
      activeConversationId: survivor.id,
      images: {
        shared: imageEntry("shared", 3),
        unique: imageEntry("unique", 1),
      },
      fullTexts: {
        "shared-text": fullTextEntry("shared-text", 2),
        "cached-only": fullTextEntry("cached-only", 0),
      },
    });

    const outcome = purgeConversation({
      document,
      conversationId: trashed.id,
    });

    expect(outcome.document.conversations.map((item) => item.id)).toEqual([
      "kept",
    ]);
    expect(outcome.document.images?.shared.referenceCount).toBe(1);
    expect(outcome.document.images?.unique).toBeUndefined();
    expect(outcome.orphanedImages).toEqual(["unique"]);
    expect(outcome.document.fullTexts?.["shared-text"]).toBeUndefined();
    expect(outcome.document.fullTexts?.["cached-only"]).toBeUndefined();
    expect(document.images?.shared.referenceCount).toBe(3);
  });

  it("没有对话继续携带全文时清掉仅有缓存条目的全文", () => {
    const cached = fullTextEntry("cached-text", 0);
    const withCarrier = documentWith(
      [
        emptyConversation({ id: "live", carryFullText: true }),
        emptyConversation({ id: "gone", deletedAt: NOW - DAY }),
      ],
      { fullTexts: { "cached-text": cached } },
    );
    expect(
      purgeConversation({ document: withCarrier, conversationId: "gone" })
        .document.fullTexts,
    ).toEqual({ "cached-text": cached });

    const withoutCarrier = documentWith(
      [
        emptyConversation({ id: "live" }),
        emptyConversation({ id: "gone", deletedAt: NOW - DAY }),
      ],
      { fullTexts: { "cached-text": cached } },
    );
    expect(
      purgeConversation({ document: withoutCarrier, conversationId: "gone" })
        .document.fullTexts,
    ).toEqual({});
  });

  it("只接受回收站里的对话：当前对话与未删除对话原样保留", () => {
    const live = emptyConversation({ id: "live" });
    const document = documentWith([live], { activeConversationId: "live" });

    expect(
      purgeConversation({ document, conversationId: "live" }).document,
    ).toBe(document);
    expect(
      purgeConversation({ document, conversationId: "missing" }).document,
    ).toBe(document);
  });
});

describe("S2-6.6 30 天懒清理", () => {
  it("未到期的对话保留，到期后随资产一起清理", () => {
    const expired = emptyConversation({
      id: "expired",
      deletedAt: NOW - 31 * DAY,
      turns: [question("question-1", { imageHashes: ["expired-image"] })],
    });
    const recent = emptyConversation({
      id: "recent",
      deletedAt: NOW - 2 * DAY,
    });
    const live = emptyConversation({ id: "live" });
    const document = documentWith([live, recent, expired], {
      images: { "expired-image": imageEntry("expired-image", 1) },
    });

    const outcome = pruneExpiredConversations(document, NOW);

    expect(outcome.changed).toBe(true);
    expect(outcome.document.conversations.map((item) => item.id)).toEqual([
      "live",
      "recent",
    ]);
    expect(outcome.document.images).toEqual({});
    expect(outcome.orphanedImages).toEqual(["expired-image"]);
  });

  it("没有到期对话时原样返回，不触发写盘", () => {
    const document = documentWith([
      emptyConversation({ id: "recent", deletedAt: NOW - 29 * DAY }),
    ]);

    const outcome = pruneExpiredConversations(document, NOW);

    expect(outcome.changed).toBe(false);
    expect(outcome.document).toBe(document);
    expect(outcome.orphanedImages).toEqual([]);
  });

  it("当前指针指向被清理的对话时置空，避免停在已不存在的对话上", () => {
    const document = documentWith(
      [emptyConversation({ id: "expired", deletedAt: NOW - 40 * DAY })],
      { activeConversationId: "expired" },
    );

    const outcome = pruneExpiredConversations(document, NOW);

    expect(outcome.document.activeConversationId).toBe("");
    expect(outcome.document.conversations).toEqual([]);
  });
});
