// Seam 2a：真实 Zotero 里的对话回收站、数据清理与损坏恢复。
// 磁盘满 / 权限失败 / OSKeyStore 不可用无法稳定制造，手工步骤见 docs/agents/seam2-runbook.md。
import { cleanupDeletedAttachmentConversations } from "../../src/modules/conversation/attachmentKey";
import type {
  AnswerTurn,
  Conversation,
  ConversationDocument,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import {
  trashConversation,
  type AskInput,
} from "../../src/modules/conversation/service";
import {
  conversationFilePath,
  emptyConversationDocument,
  loadConversationDocument,
  writeConversationDocument,
} from "../../src/modules/conversation/store";
import {
  TRASH_EMPTY_LABEL,
  TRASH_ENTRY_LABEL,
  PURGE_LABEL,
  RESTORE_LABEL,
  createConversationList,
  type ConversationListItem,
} from "../../src/modules/ui/conversationList";
import {
  clearAllConversations,
  purgeConversationAssets,
  restoreConversation,
  sweepExpiredTrash,
} from "../../src/modules/conversation/trash";
import {
  CLEAR_CONFIRM_SUMMARY,
  CLEAR_CONVERSATIONS_BUTTON_ID,
  CLEAR_STATUS_ID,
  mountClearConversations,
} from "../../src/modules/prefs/diagnostics";
import { imageFilePath } from "../../src/modules/images/store";
import { pluginDataPath } from "../../src/modules/storage/file";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
} from "../../src/modules/profiles/store";

const DAY = 24 * 60 * 60 * 1000;
const KEY_CHARS = "{{SECRET_9rtjp2aa}}";
const createdKeys: string[] = [];
const createdItemIDs: number[] = [];
const createdImageHashes: string[] = [];

function testKey(): string {
  let key = "TRS";
  while (key.length < 8) {
    key += KEY_CHARS[Math.floor(Math.random() * KEY_CHARS.length)];
  }
  createdKeys.push(key);
  return key;
}

function questionFixture(
  id: string,
  options: { imageHashes?: string[]; fullTextHash?: string } = {},
): QuestionTurn {
  const context: QuestionTurn["context"] = {
    imageHashes: options.imageHashes ?? [],
    carryFullText: !!options.fullTextHash,
  };
  if (options.fullTextHash) {
    context.fullTextHash = options.fullTextHash;
  }
  return {
    kind: "question",
    id,
    text: "什么是注意力机制？",
    createdAt: 1_700_000_000_000,
    context,
    profileId: "profile-1",
    modelId: "model-1",
  };
}

function answerFixture(id: string): AnswerTurn {
  return { kind: "answer", id, content: "注意力是加权求和。", status: "ok" };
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

function documentFixture(
  conversations: Conversation[],
  extra: Partial<ConversationDocument> = {},
): ConversationDocument {
  return {
    ...emptyConversationDocument(Zotero.Libraries.userLibraryID),
    activeConversationId: conversations[0]?.id ?? "",
    conversations,
    ...extra,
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

async function imageFixture(hash: string): Promise<string> {
  createdImageHashes.push(hash);
  await rawWrite(imageFilePath(hash), `image-${hash}`);
  return hash;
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

function trashInput(
  document: ConversationDocument,
  conversationId: string,
): Parameters<typeof trashConversation>[0] {
  return {
    document,
    conversationId,
    profileId: "profile-1",
    modelId: "model-1",
  } as Parameters<typeof trashConversation>[0] & AskInput;
}

describe("对话回收站、数据清理与损坏恢复", function () {
  afterEach(async function () {
    for (const key of createdKeys.splice(0)) {
      await removeIfPresent(conversationFilePath(key));
      for (const copy of await isolatedCopiesOf(key)) {
        await removeIfPresent(copy);
      }
    }
    for (const hash of createdImageHashes.splice(0)) {
      await removeIfPresent(imageFilePath(hash));
    }
    for (const itemID of createdItemIDs.splice(0)) {
      const item = Zotero.Items.get(itemID);
      if (item) {
        await item.eraseTx();
      }
    }
  });

  it("移入回收站后隐藏当前对话并回退到最近更新的未删对话", async function () {
    const key = testKey();
    const older = conversationFixture("conversation-older", { updatedAt: 10 });
    const active = conversationFixture("conversation-active", {
      updatedAt: 20,
      turns: [questionFixture("question-1"), answerFixture("answer-1")],
    });
    await writeConversationDocument(
      key,
      documentFixture([older, active], { activeConversationId: active.id }),
    );

    const loaded = await loadConversationDocument(key);
    const trashed = trashConversation(trashInput(loaded.document, active.id));
    await writeConversationDocument(key, trashed);

    const reloaded = await loadConversationDocument(key);
    const hidden = reloaded.document.conversations.filter(
      (conversation: Conversation) => !conversation.deletedAt,
    );
    expect(hidden.map((conversation: Conversation) => conversation.id)).to.eql([
      older.id,
    ]);
    expect(reloaded.document.activeConversationId).to.equal(older.id);
    const deleted = reloaded.document.conversations.find(
      (conversation: Conversation) => conversation.id === active.id,
    );
    expect(deleted.deletedAt).to.be.a("number");
  });

  it("回收站里的唯一对话被删后新建空对话，而不是停在已删对话上", function () {
    const only = conversationFixture("conversation-only");
    const trashed = trashConversation(
      trashInput(documentFixture([only]), only.id),
    );

    const live = trashed.conversations.filter(
      (conversation) => !conversation.deletedAt,
    );
    expect(live).to.have.lengthOf(1);
    expect(live[0].id).to.not.equal(only.id);
    expect(trashed.activeConversationId).to.equal(live[0].id);
  });

  it("恢复后对话重新出现在列表里，删除时间消失", async function () {
    const key = testKey();
    const trashed = conversationFixture("conversation-trashed", {
      deletedAt: Date.now() - DAY,
      turns: [questionFixture("question-1")],
    });
    await writeConversationDocument(
      key,
      documentFixture([trashed], { activeConversationId: "" }),
    );

    const loaded = await loadConversationDocument(key);
    await writeConversationDocument(
      key,
      restoreConversation({
        document: loaded.document,
        conversationId: trashed.id,
      }),
    );

    const reloaded = await loadConversationDocument(key);
    expect(reloaded.document.conversations).to.have.lengthOf(1);
    expect(reloaded.document.conversations[0].deletedAt).to.equal(undefined);
    expect(reloaded.document.conversations[0].turns).to.have.lengthOf(1);
  });

  it("彻底删除按提问次数归还引用，只有无引用图片文件被清理", async function () {
    const key = testKey();
    const shared = await imageFixture("trash-shared-image");
    const only = await imageFixture("trash-only-image");
    const gone = conversationFixture("conversation-gone", {
      deletedAt: Date.now() - DAY,
      turns: [
        questionFixture("question-1", {
          imageHashes: [shared, only],
          fullTextHash: "trash-full-text",
        }),
        questionFixture("question-2", { imageHashes: [shared] }),
      ],
    });
    const kept = conversationFixture("conversation-kept", {
      turns: [questionFixture("question-3", { imageHashes: [shared] })],
    });
    await writeConversationDocument(
      key,
      documentFixture([kept, gone], {
        activeConversationId: kept.id,
        images: {
          [shared]: {
            hash: shared,
            mimeType: "image/png",
            width: 8,
            height: 8,
            byteLength: 8,
            referenceCount: 3,
          },
          [only]: {
            hash: only,
            mimeType: "image/png",
            width: 8,
            height: 8,
            byteLength: 8,
            referenceCount: 1,
          },
        },
        fullTexts: {
          "trash-full-text": {
            hash: "trash-full-text",
            text: "第 1 页\n注意力机制",
            referenceCount: 1,
          },
        },
      }),
    );

    const loaded = await loadConversationDocument(key);
    const outcome = await purgeConversationAssets({
      attachmentKey: key,
      document: loaded.document,
      conversationId: gone.id,
    });
    await writeConversationDocument(key, outcome.document);

    expect(await IOUtils.exists(imageFilePath(only))).to.equal(false);
    expect(await IOUtils.exists(imageFilePath(shared))).to.equal(true);

    const reloaded = await loadConversationDocument(key);
    expect(reloaded.document.conversations).to.have.lengthOf(1);
    expect(reloaded.document.images?.[shared].referenceCount).to.equal(1);
    expect(reloaded.document.images?.[only]).to.equal(undefined);
    expect(reloaded.document.fullTexts?.["trash-full-text"]).to.equal(
      undefined,
    );
  });

  it("图片仍被别的附件引用时只减引用，不删图片文件", async function () {
    const key = testKey();
    const otherKey = testKey();
    const shared = await imageFixture("trash-cross-attachment-image");
    const entry = {
      hash: shared,
      mimeType: "image/png",
      width: 8,
      height: 8,
      byteLength: 8,
    };
    await writeConversationDocument(
      otherKey,
      documentFixture(
        [
          conversationFixture("conversation-other", {
            turns: [
              questionFixture("question-other", { imageHashes: [shared] }),
            ],
          }),
        ],
        { images: { [shared]: { ...entry, referenceCount: 1 } } },
      ),
    );
    await writeConversationDocument(
      key,
      documentFixture(
        [
          conversationFixture("conversation-gone", {
            deletedAt: Date.now() - DAY,
            turns: [questionFixture("question-1", { imageHashes: [shared] })],
          }),
        ],
        {
          activeConversationId: "",
          images: { [shared]: { ...entry, referenceCount: 1 } },
        },
      ),
    );

    const loaded = await loadConversationDocument(key);
    const outcome = await purgeConversationAssets({
      attachmentKey: key,
      document: loaded.document,
      conversationId: "conversation-gone",
    });
    await writeConversationDocument(key, outcome.document);

    expect(outcome.orphanedImages).to.eql([shared]);
    expect(await IOUtils.exists(imageFilePath(shared))).to.equal(true);
  });

  it("附件数据加载时懒清理到期对话，未到期的不动", async function () {
    const key = testKey();
    const expiredImage = await imageFixture("trash-expired-image");
    const recent = conversationFixture("conversation-recent", {
      deletedAt: Date.now() - 2 * DAY,
    });
    const expired = conversationFixture("conversation-expired", {
      deletedAt: Date.now() - 31 * DAY,
      turns: [questionFixture("question-1", { imageHashes: [expiredImage] })],
    });
    await writeConversationDocument(
      key,
      documentFixture([recent, expired], {
        activeConversationId: "",
        images: {
          [expiredImage]: {
            hash: expiredImage,
            mimeType: "image/png",
            width: 8,
            height: 8,
            byteLength: 8,
            referenceCount: 1,
          },
        },
      }),
    );

    const loaded = await loadConversationDocument(key);

    expect(loaded.document.conversations.map((item) => item.id)).to.eql([
      recent.id,
    ]);
    expect(await IOUtils.exists(imageFilePath(expiredImage))).to.equal(false);
    const onDisk = JSON.parse(await rawRead(conversationFilePath(key)));
    expect(
      onDisk.conversations.map((conversation: Conversation) => conversation.id),
    ).to.eql([recent.id]);
  });

  it("插件启动时清理从未被打开的到期对话，损坏文件留给加载去隔离", async function () {
    const expiredKey = testKey();
    await writeConversationDocument(
      expiredKey,
      documentFixture([
        conversationFixture("conversation-expired", {
          deletedAt: Date.now() - 40 * DAY,
        }),
      ]),
    );
    const brokenKey = testKey();
    const broken = '{"schemaVersion": 1, "conversations": [';
    await rawWrite(conversationFilePath(brokenKey), broken);

    await sweepExpiredTrash();

    const swept = JSON.parse(await rawRead(conversationFilePath(expiredKey)));
    expect(swept.conversations).to.eql([]);
    expect(await rawRead(conversationFilePath(brokenKey))).to.equal(broken);

    const loaded = await loadConversationDocument(brokenKey);
    expect(loaded.status).to.equal("corrupt");
    expect(await isolatedCopiesOf(brokenKey)).to.have.lengthOf(1);
  });

  it("清空全部对话要二次确认，回收站一起清掉而模型配置保留", async function () {
    const win = Zotero.getMainWindow();
    const doc: Document = win.document;
    const profilesPath = pluginDataPath("profiles.json");
    const profilesBefore = (await IOUtils.exists(profilesPath))
      ? await rawRead(profilesPath)
      : "";
    const lastProfileBefore = readLastProfileId();

    const liveKey = testKey();
    await writeConversationDocument(
      liveKey,
      documentFixture([conversationFixture("conversation-live")]),
    );
    const trashKey = testKey();
    await writeConversationDocument(
      trashKey,
      documentFixture([
        conversationFixture("conversation-trashed", {
          deletedAt: Date.now() - DAY,
        }),
      ]),
    );
    const image = await imageFixture("trash-clear-image");

    const host = doc.createElement("div");
    host.id = "zah-clear-probe";
    const button = doc.createElement("button");
    button.id = CLEAR_CONVERSATIONS_BUTTON_ID;
    button.type = "button";
    button.textContent = "清空全部对话";
    const status = doc.createElement("div");
    status.id = CLEAR_STATUS_ID;
    status.setAttribute("role", "status");
    host.append(button, status);
    doc.documentElement.append(host);
    mountClearConversations(win as Window);

    try {
      button.click();
      expect(status.textContent).to.equal(CLEAR_CONFIRM_SUMMARY);
      expect(await IOUtils.exists(conversationFilePath(liveKey))).to.equal(
        true,
      );

      button.click();
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (status.dataset.kind === "ok") {
          break;
        }
        await Zotero.Promise.delay(50);
      }
      expect(status.dataset.kind).to.equal("ok");
      expect(await IOUtils.exists(conversationFilePath(liveKey))).to.equal(
        false,
      );
      expect(await IOUtils.exists(conversationFilePath(trashKey))).to.equal(
        false,
      );
      expect(await IOUtils.exists(imageFilePath(image))).to.equal(false);
      if (profilesBefore) {
        expect(await rawRead(profilesPath)).to.equal(profilesBefore);
      }
      expect(readLastProfileId()).to.equal(lastProfileBefore);
    } finally {
      host.remove();
    }
  });

  it("清空全部对话的报告里给出附件数量", async function () {
    const key = testKey();
    await writeConversationDocument(
      key,
      documentFixture([conversationFixture("conversation-1")]),
    );

    const result = await clearAllConversations();

    expect(result.attachments).to.be.at.least(1);
    expect(await IOUtils.exists(conversationFilePath(key))).to.equal(false);
  });

  it("附件移入 Zotero 回收站保留对话，永久删除后清理对话与无引用图片", async function () {
    const libraryID = Zotero.Libraries.userLibraryID;
    const item = new Zotero.Item("book");
    item.libraryID = libraryID;
    item.setField("title", "trash-recovery-attachment");
    await item.saveTx();
    createdItemIDs.push(item.id);
    createdKeys.push(item.key);

    const sharedImage = await imageFixture("trash-attachment-shared");
    const ownImage = await imageFixture("trash-attachment-own");
    const survivor = new Zotero.Item("book");
    survivor.libraryID = libraryID;
    survivor.setField("title", "trash-recovery-survivor");
    await survivor.saveTx();
    createdItemIDs.push(survivor.id);
    createdKeys.push(survivor.key);
    await writeConversationDocument(
      survivor.key,
      documentFixture([
        conversationFixture("conversation-survivor", {
          turns: [
            questionFixture("question-survivor", {
              imageHashes: [sharedImage],
            }),
          ],
        }),
      ]),
    );
    await writeConversationDocument(
      item.key,
      documentFixture([
        conversationFixture("conversation-doomed", {
          turns: [
            questionFixture("question-doomed", {
              imageHashes: [sharedImage, ownImage],
            }),
          ],
        }),
      ]),
    );

    item.deleted = true;
    await item.saveTx();
    await cleanupDeletedAttachmentConversations();
    expect(await IOUtils.exists(conversationFilePath(item.key))).to.equal(true);
    expect(await IOUtils.exists(imageFilePath(ownImage))).to.equal(true);

    await item.eraseTx();
    await cleanupDeletedAttachmentConversations();
    expect(await IOUtils.exists(conversationFilePath(item.key))).to.equal(
      false,
    );
    expect(await IOUtils.exists(imageFilePath(ownImage))).to.equal(false);
    expect(await IOUtils.exists(imageFilePath(sharedImage))).to.equal(true);
  });

  it("损坏的 JSON 与未知版本都改名隔离，原内容不被覆盖", async function () {
    const brokenKey = testKey();
    const broken = '{"schemaVersion": 1, "conversations": [';
    await rawWrite(conversationFilePath(brokenKey), broken);
    const loaded = await loadConversationDocument(brokenKey);
    const copies = await isolatedCopiesOf(brokenKey);

    expect(loaded.status).to.equal("corrupt");
    expect(loaded.document).to.equal(null);
    expect(copies).to.have.lengthOf(1);
    expect(await rawRead(copies[0])).to.equal(broken);

    const futureKey = testKey();
    const future = JSON.stringify({ schemaVersion: 99, conversations: [] });
    await rawWrite(conversationFilePath(futureKey), future);
    const futureLoad = await loadConversationDocument(futureKey);
    expect(futureLoad.status).to.equal("corrupt");
    expect(await rawRead((await isolatedCopiesOf(futureKey))[0])).to.equal(
      future,
    );
  });

  it("对话回收站视图显示删除与到期信息，并能恢复或彻底删除", function () {
    const win: any = Zotero.getMainWindow();
    const doc: Document = win.document;
    const anchor = doc.createElement("button");
    anchor.textContent = "对话标题";
    doc.documentElement.append(anchor);

    const restored: string[] = [];
    const purged: string[] = [];
    const list = createConversationList(win, {
      onSwitch: () => {},
      onRename: () => {},
      onTrash: () => {},
      onRestore: (id) => restored.push(id),
      onPurge: (id) => purged.push(id),
    });
    const popover = () =>
      doc.querySelector<HTMLElement>(".zah-conversation-list");
    const items: ConversationListItem[] = [
      {
        id: "live",
        title: "当前对话",
        updatedAt: 20,
        current: true,
        trashable: true,
      },
    ];
    const trash = [
      {
        id: "trashed-1",
        title: "被删对话",
        updatedAt: 10,
        deletedAt: Date.now() - 3 * DAY - 1000,
      },
      {
        id: "trashed-2",
        title: "彻底删除目标",
        updatedAt: 5,
        deletedAt: Date.now() - 2 * DAY,
      },
    ];

    try {
      list.open(anchor, { items, trashCount: trash.length, trash });
      const footer = popover()?.querySelector<HTMLElement>(
        ".zah-conversation-footer .zah-conversation-trash",
      );
      expect(footer?.textContent).to.contain(TRASH_ENTRY_LABEL);
      footer?.click();

      const trashRows = () =>
        Array.from(
          popover()?.querySelectorAll<HTMLElement>(".zah-trash-item") ?? [],
        );
      expect(trashRows()).to.have.lengthOf(2);
      const meta = trashRows()[0].querySelector(".zah-conversation-time");
      expect(meta?.textContent).to.contain("删除于");
      expect(meta?.textContent).to.contain("还有 27 天到期");

      const restoreButton = Array.from(
        trashRows()[0].querySelectorAll<HTMLElement>("button"),
      ).find((button) => button.textContent === RESTORE_LABEL);
      restoreButton?.click();
      expect(restored).to.eql(["trashed-1"]);
      expect(trashRows()).to.have.lengthOf(1);

      const purgeButton = Array.from(
        trashRows()[0].querySelectorAll<HTMLElement>("button"),
      ).find((button) => button.textContent === PURGE_LABEL);
      purgeButton?.click();
      expect(purged).to.eql(["trashed-2"]);
      expect(
        popover()?.querySelector(".zah-conversation-empty")?.textContent,
      ).to.equal(TRASH_EMPTY_LABEL);
    } finally {
      list.close();
      anchor.remove();
    }
  });
});
