// e2e S2-5.4 / S2-10.1：真实 Zotero 里的对话持久化（重启前后的读回、损坏隔离、永久删除清理）。
// 真进程重启由 `test/e2e-restart/restart.test.ts`「S2-5.1 / 5.4 / 8.5 重启后恢复」覆盖，
// 交接状态由 `test/e2e/twoPhaseHandoff.test.ts`「S2-5.1 / 5.4 / 8.5 两阶段重启的阶段 A：交接状态」写出，
// 跨 PDF 附件隔离由本文件与重启阶段的「S2-5.4 另一个 PDF 附件看不到这段对话」两侧各锁一次。
import { cleanupDeletedAttachmentConversations } from "../../src/modules/conversation/attachmentKey";
import { CONVERSATION_SCHEMA_VERSION } from "../../src/modules/conversation/schema";
import type {
  AnswerTurn,
  Conversation,
  ConversationDocument,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  emptyConversationDocument,
  loadConversationDocument,
  writeConversationDocument,
} from "../../src/modules/conversation/store";
import { pluginDataPath } from "../../src/modules/storage/file";

const KEY_CHARS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const createdKeys: string[] = [];
const createdItemIDs: number[] = [];

function testKey(): string {
  let key = "PST";
  while (key.length < 8) {
    key += KEY_CHARS[Math.floor(Math.random() * KEY_CHARS.length)];
  }
  createdKeys.push(key);
  return key;
}

function conversationFixture(
  id: string,
  overrides: Partial<Conversation> = {},
): Conversation {
  return {
    id,
    title: "对话",
    titleSource: "temp",
    createdAt: 1,
    updatedAt: 2,
    carryFullText: false,
    currentProfileId: "profile-1",
    modelByProfile: { "profile-1": "model-1" },
    turns: [],
    ...overrides,
  };
}

async function rawWrite(path: string, text: string): Promise<void> {
  await IOUtils.makeDirectory(PathUtils.parent(path) as string, {
    createAncestors: true,
    ignoreExisting: true,
  });
  await IOUtils.writeUTF8(path, text);
}

async function rawRead(path: string): Promise<string> {
  return IOUtils.readUTF8(path);
}

async function isolatedCopiesOf(attachmentKey: string): Promise<string[]> {
  const dir = PathUtils.parent(conversationFilePath(attachmentKey)) as string;
  const found: string[] = [];
  if (!(await IOUtils.exists(dir))) {
    return found;
  }
  await Zotero.File.iterateDirectory(dir, (entry) => {
    if (
      !entry.isDir &&
      entry.name.startsWith(`${attachmentKey}.json.corrupt-`)
    ) {
      found.push(entry.path);
    }
  });
  return found;
}

async function removeIfPresent(path: string): Promise<void> {
  await IOUtils.remove(path, { ignoreAbsent: true });
}

describe("S2-5.4 / 10.1 对话按 PDF 附件 key 持久化", function () {
  afterEach(async function () {
    for (const key of createdKeys.splice(0)) {
      await removeIfPresent(conversationFilePath(key));
      for (const copy of await isolatedCopiesOf(key)) {
        await removeIfPresent(copy);
      }
    }
    for (const itemID of createdItemIDs.splice(0)) {
      const item = Zotero.Items.get(itemID);
      if (item) {
        await item.eraseTx();
      }
    }
  });

  it("重新读取同一 PDF 附件的文件恢复全部对话、当前指针与终态状态", async function () {
    const key = testKey();
    const question: QuestionTurn = {
      kind: "question",
      id: "question-1",
      text: "什么是注意力机制？",
      createdAt: 1_700_000_000_000,
      material: { imageHashes: ["hash-1"], carryFullText: true },
      profileId: "profile-1",
      modelId: "model-1",
    };
    const answer: AnswerTurn = {
      kind: "answer",
      id: "answer-1",
      content: "半截回答",
      reasoning: "先看摘要再看结论。",
      usage: {
        prompt: 120,
        completion: 30,
        total: 150,
        cached: 64,
        contextWindow: 128000,
      },
      status: "stopped",
    };
    const document: ConversationDocument = {
      ...emptyConversationDocument(Zotero.Libraries.userLibraryID),
      activeConversationId: "conversation-2",
      conversations: [
        conversationFixture("conversation-1"),
        conversationFixture("conversation-2", {
          title: "注意力机制",
          titleSource: "manual",
          carryFullText: true,
          currentProfileId: "profile-2",
          modelByProfile: { "profile-1": "model-1", "profile-2": "model-2" },
          turns: [question, answer],
        }),
      ],
    };
    await writeConversationDocument(key, document);

    const raw = await rawRead(conversationFilePath(key));
    expect(raw).to.contain(`"schemaVersion": ${CONVERSATION_SCHEMA_VERSION}`);
    expect(JSON.parse(raw).schemaVersion).to.equal(CONVERSATION_SCHEMA_VERSION);

    const reloaded = await loadConversationDocument(key);
    const active = reloaded.document!.conversations.find(
      (conversation: Conversation) =>
        conversation.id === reloaded.document!.activeConversationId,
    )!;

    expect(reloaded.status).to.equal("loaded");
    expect(reloaded.document!.conversations).to.have.lengthOf(2);
    expect(active.carryFullText).to.equal(true);
    expect(active.modelByProfile).to.deep.equal({
      "profile-1": "model-1",
      "profile-2": "model-2",
    });
    expect(active.turns).to.deep.equal([question, answer]);
  });

  it("不同 PDF 附件的文件互相隔离，未落盘的 PDF 附件从空对话开始", async function () {
    const firstKey = testKey();
    const secondKey = testKey();
    await writeConversationDocument(firstKey, {
      ...emptyConversationDocument(Zotero.Libraries.userLibraryID),
      activeConversationId: "conversation-1",
      conversations: [
        conversationFixture("conversation-1", { title: "第一份" }),
      ],
    });
    await writeConversationDocument(secondKey, {
      ...emptyConversationDocument(Zotero.Libraries.userLibraryID),
      activeConversationId: "conversation-9",
      conversations: [
        conversationFixture("conversation-9", { title: "第二份" }),
      ],
    });

    const first = await loadConversationDocument(firstKey);
    const second = await loadConversationDocument(secondKey);
    const absent = await loadConversationDocument(testKey());

    expect(first.document!.conversations[0].title).to.equal("第一份");
    expect(second.document!.conversations[0].title).to.equal("第二份");
    expect(absent.status).to.equal("absent");
    expect(absent.document).to.equal(null);
  });

  it("JSON 损坏时隔离原文件而不是覆盖，并从空对话开始", async function () {
    const key = testKey();
    const broken = '{"schemaVersion": 1, "conversations": [';
    await rawWrite(conversationFilePath(key), broken);

    const loaded = await loadConversationDocument(key);
    const copies = await isolatedCopiesOf(key);

    expect(loaded.status).to.equal("corrupt");
    expect(loaded.document).to.equal(null);
    expect(await IOUtils.exists(conversationFilePath(key))).to.equal(false);
    expect(copies).to.have.lengthOf(1);
    expect(await rawRead(copies[0])).to.equal(broken);
  });

  it("schemaVersion 未知时同样隔离原文件", async function () {
    const key = testKey();
    const future = JSON.stringify({ schemaVersion: 99, conversations: [] });
    await rawWrite(conversationFilePath(key), future);

    const loaded = await loadConversationDocument(key);
    const copies = await isolatedCopiesOf(key);

    expect(loaded.status).to.equal("corrupt");
    expect(loaded.document).to.equal(null);
    expect(await IOUtils.exists(conversationFilePath(key))).to.equal(false);
    expect(copies).to.have.lengthOf(1);
    expect(await rawRead(copies[0])).to.equal(future);
  });

  it("永久删除 PDF 附件时清理其对话数据与无引用图片", async function () {
    const libraryID = Zotero.Libraries.userLibraryID;
    const surviving = new Zotero.Item("book");
    surviving.libraryID = libraryID;
    surviving.setField("title", "persistence-cleanup-fixture");
    await surviving.saveTx();
    createdItemIDs.push(surviving.id);

    const keptHash = "kept-image-hash";
    const goneHash = "gone-image-hash";
    const orphanHash = "orphan-image-hash";
    await rawWrite(pluginDataPath("images", keptHash), "kept");
    await rawWrite(pluginDataPath("images", `${goneHash}.png`), "gone");
    await rawWrite(pluginDataPath("images", orphanHash), "orphan");

    const keptQuestion: QuestionTurn = {
      kind: "question",
      id: "question-kept",
      text: "仍在的 PDF 附件",
      createdAt: 1,
      material: { imageHashes: [keptHash], carryFullText: false },
      profileId: "profile-1",
      modelId: "model-1",
    };
    await writeConversationDocument(surviving.key, {
      ...emptyConversationDocument(libraryID),
      activeConversationId: "conversation-kept",
      conversations: [
        conversationFixture("conversation-kept", { turns: [keptQuestion] }),
      ],
    });
    const goneKey = testKey();
    await writeConversationDocument(goneKey, {
      ...emptyConversationDocument(libraryID),
      activeConversationId: "conversation-gone",
      conversations: [
        conversationFixture("conversation-gone", {
          turns: [
            {
              ...keptQuestion,
              id: "question-gone",
              material: { imageHashes: [goneHash], carryFullText: false },
            },
          ],
        }),
      ],
    });

    await cleanupDeletedAttachmentConversations();

    expect(await IOUtils.exists(conversationFilePath(surviving.key))).to.equal(
      true,
    );
    expect(await IOUtils.exists(conversationFilePath(goneKey))).to.equal(false);
    expect(await IOUtils.exists(pluginDataPath("images", keptHash))).to.equal(
      true,
    );
    expect(
      await IOUtils.exists(pluginDataPath("images", `${goneHash}.png`)),
    ).to.equal(false);
    expect(await IOUtils.exists(pluginDataPath("images", orphanHash))).to.equal(
      false,
    );
  });
});
