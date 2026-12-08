// e2e S2-6：对话列表 popover、快捷命令识别与按 PDF 附件 key 落盘的模型记忆。
// 真实点击 header 标题与加号由 `test/e2e/header-entry.test.ts`「S2-6.3 / 9.2 section 头部的入口」与
// `test/e2e/layout-entries.test.ts`「S2-6.1 / 6.2 header 加号与 /new 一致，空新建无操作」覆盖；
// 真进程重启由 `test/e2e-restart/restart.test.ts`「S2-5.1 / 5.4 / 8.5 重启后恢复」覆盖。
import {
  newConversation,
  rename,
  switchActive,
  trashConversation,
} from "../../src/modules/conversation/service";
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
import { parseSlashCommand } from "../../src/modules/conversation/attachmentConversations";
import { createComposer } from "../../src/modules/ui/composer";
import { emptyDraft, withText } from "../../src/modules/draft/draft";
import { PROFILES_SCHEMA_VERSION } from "../../src/modules/profiles/schema";
import type { SidebarState } from "../../src/modules/ui/state";
import {
  CONVERSATION_LIST_EMPTY_LABEL,
  createConversationList,
  relativeTime,
  TRASH_EMPTY_LABEL,
  TRASH_ENTRY_LABEL,
  TRASH_VIEW_BACK_LABEL,
} from "../../src/modules/ui/conversationList";
import type { ConversationListItem } from "../../src/modules/ui/conversationList";
import { createSidebarHost } from "./sidebarHost";

const KEY_CHARS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const createdKeys: string[] = [];

function testKey(): string {
  let key = "CNV";
  while (key.length < 8) {
    key += KEY_CHARS[Math.floor(Math.random() * KEY_CHARS.length)];
  }
  createdKeys.push(key);
  return key;
}

function question(text: string): QuestionTurn {
  return {
    kind: "question",
    id: `question-${text}`,
    text,
    createdAt: 1_700_000_000_000,
    material: { imageHashes: [], carryFullText: false },
    profileId: "profile-1",
    modelId: "model-1",
  };
}

function answer(content: string): AnswerTurn {
  return { kind: "answer", id: `answer-${content}`, content, status: "ok" };
}

function conversation(
  id: string,
  overrides: Partial<Conversation> = {},
): Conversation {
  return {
    id,
    title: `对话 ${id}`,
    titleSource: "temp",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    carryFullText: false,
    currentProfileId: "profile-1",
    modelByProfile: { "profile-1": "model-1" },
    turns: [question(id), answer(`回答 ${id}`)],
    ...overrides,
  };
}

function item(
  overrides: Partial<ConversationListItem> = {},
): ConversationListItem {
  return {
    id: "conversation-1",
    title: "注意力机制综述",
    updatedAt: 1_700_000_000_000,
    current: false,
    trashable: true,
    ...overrides,
  };
}

interface ListProbe {
  anchor: HTMLElement;
  switches: string[];
  renames: Array<{ id: string; title: string }>;
  trashed: string[];
  items(): HTMLElement[];
  popover(): HTMLElement | null;
  open(items: ConversationListItem[], trashCount?: number): void;
  remove(): void;
}

function mountList(win: any): ListProbe {
  const doc: Document = win.document;
  const anchor = doc.createElement("button");
  anchor.type = "button";
  anchor.textContent = "对话标题";
  anchor.style.cssText = "position:fixed;top:0;left:0;";
  doc.documentElement!.append(anchor);

  const switches: string[] = [];
  const renames: Array<{ id: string; title: string }> = [];
  const trashed: string[] = [];
  const list = createConversationList(win, {
    onSwitch: (id) => switches.push(id),
    onRename: (id, title) => renames.push({ id, title }),
    onTrash: (id) => trashed.push(id),
  });

  const popover = () =>
    doc.querySelector<HTMLElement>(".zah-conversation-list");

  return {
    anchor,
    switches,
    renames,
    trashed,
    items: () =>
      Array.from(
        popover()?.querySelectorAll<HTMLElement>(".zah-conversation-item") ??
          [],
      ),
    popover,
    open(items, trashCount = 0) {
      list.open(anchor, { items, trashCount });
    },
    remove() {
      list.close();
      anchor.remove();
    },
  };
}

function keydown(win: any, target: Element, key: string): void {
  target.dispatchEvent(
    new win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
}

async function removeIfPresent(path: string): Promise<void> {
  await IOUtils.remove(path, { ignoreAbsent: true });
}

function composerState(
  draft: string,
  unknownCommand: string | null,
): SidebarState {
  const typed = withText(emptyDraft(), draft);
  return {
    conversation: {
      id: "conversation-probe",
      title: "新对话",
      carryFullText: false,
    },
    turns: [],
    composer: {
      draft: typed,
      streaming: false,
      sendEnabled: typed.text.trim().length > 0,
      unknownCommand,
    },
    models: { current: null, configured: false },
    notice: null,
    usage: {
      hasUsage: false,
      cachedPercent: null,
      contextPercent: null,
      tokensText: "",
    },
    needsProfileSetup: true,
  };
}

describe("S2-6 对话列表、新建对话与模型记忆", function () {
  this.timeout(30000);

  let win: any;

  before(function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
  });

  describe("S2-6.3 对话列表 popover", function () {
    it("列出传入的对话，当前项高亮", function () {
      const probe = mountList(win);
      try {
        probe.open([
          item({ id: "a", current: true }),
          item({ id: "b", updatedAt: 1_700_000_500_000 }),
        ]);
        const items = probe.items();
        expect(items).to.have.length(2);
        expect(items[0]?.dataset.conversationId).to.equal("a");
        expect(items[0]?.getAttribute("aria-selected")).to.equal("true");
        expect(items[1]?.getAttribute("aria-selected")).to.equal("false");
        expect(probe.popover()?.getAttribute("role")).to.equal("listbox");
      } finally {
        probe.remove();
      }
    });

    it("↑↓ 移动、Enter 选择非当前项，Escape 关闭并把焦点还给标题", function () {
      const probe = mountList(win);
      try {
        probe.open([
          item({ id: "a", current: true }),
          item({ id: "b", updatedAt: 1_700_000_500_000 }),
        ]);
        const [first, second] = probe.items();
        first?.focus();
        keydown(win, first!, "ArrowDown");
        expect(win.document.activeElement).to.equal(second);
        keydown(win, second!, "Enter");
        expect(probe.switches).to.deep.equal(["b"]);
        expect(probe.popover()).to.equal(null);
        expect(win.document.activeElement).to.equal(probe.anchor);

        probe.open([item({ id: "a", current: true }), item({ id: "b" })]);
        const reopened = probe.items()[0]!;
        reopened.focus();
        keydown(win, reopened, "Escape");
        expect(probe.popover()).to.equal(null);
        expect(win.document.activeElement).to.equal(probe.anchor);
        expect(probe.switches).to.deep.equal(["b"]);
      } finally {
        probe.remove();
      }
    });

    it("重命名就地编辑：Enter 确认、Escape 取消、空串不生效", function () {
      const probe = mountList(win);
      try {
        probe.open([item({ id: "a", current: true }), item({ id: "b" })]);

        const renameInputFor = (): HTMLInputElement | null =>
          probe
            .popover()
            ?.querySelector<HTMLInputElement>(".zah-conversation-rename") ??
          null;

        const renameButton = (index: number): HTMLElement => {
          const row = probe.items()[index];
          const button = row?.querySelector<HTMLElement>(
            'button[title="重命名"]',
          );
          if (!button) {
            throw new Error("未找到重命名按钮");
          }
          return button;
        };

        renameButton(1).click();
        const input = renameInputFor();
        expect(input, "未进入重命名输入态").to.exist;
        input!.value = "手动标题";
        keydown(win, input!, "Enter");
        expect(probe.renames).to.deep.equal([{ id: "b", title: "手动标题" }]);
        expect(renameInputFor()).to.equal(null);

        renameButton(1).click();
        const cancelled = renameInputFor()!;
        cancelled.value = "不要保存";
        keydown(win, cancelled, "Escape");
        expect(probe.renames).to.deep.equal([{ id: "b", title: "手动标题" }]);

        renameButton(1).click();
        const blank = renameInputFor()!;
        blank.value = "   ";
        keydown(win, blank, "Enter");
        expect(probe.renames).to.have.length(1);
      } finally {
        probe.remove();
      }
    });

    it("移入回收站后项消失、计数加一，底部入口可打开回收站", function () {
      const probe = mountList(win);
      try {
        probe.open([item({ id: "a", current: true }), item({ id: "b" })]);
        probe
          .items()[1]
          ?.querySelector<HTMLElement>('button[title="移入回收站"]')
          ?.click();
        expect(probe.trashed).to.deep.equal(["b"]);
        expect(probe.items()).to.have.length(1);
        expect(probe.popover()?.textContent).to.contain(
          CONVERSATION_LIST_EMPTY_LABEL,
        );
        const trashEntry = probe
          .popover()
          ?.querySelector<HTMLElement>(".zah-conversation-trash");
        expect(trashEntry?.textContent).to.contain(TRASH_ENTRY_LABEL);
        expect(trashEntry?.textContent).to.contain("1");
        expect((trashEntry as HTMLButtonElement | null)?.disabled).to.equal(
          false,
        );
        expect(trashEntry?.getAttribute("aria-disabled")).to.equal("false");
        expect((trashEntry as HTMLButtonElement | null)?.hidden).to.equal(
          false,
        );
        (trashEntry as HTMLButtonElement).click();
        expect(probe.popover()?.textContent).to.contain(TRASH_VIEW_BACK_LABEL);
        expect(probe.popover()?.textContent).to.contain(TRASH_EMPTY_LABEL);
      } finally {
        probe.remove();
      }
    });

    it("只有当前对话时显示空态", function () {
      const probe = mountList(win);
      try {
        probe.open([item({ id: "a", current: true })]);
        expect(probe.items()).to.have.length(1);
        expect(probe.popover()?.textContent).to.contain(
          CONVERSATION_LIST_EMPTY_LABEL,
        );
      } finally {
        probe.remove();
      }
    });

    it("相对时间按天与年分档", function () {
      const now = new Date(2026, 10, 20, 12, 0, 0).getTime();
      expect(relativeTime(now, now - 1000, win)).to.equal("刚刚");
      expect(relativeTime(now, now - 3 * 60_000, win)).to.equal("3 分钟前");
      expect(
        relativeTime(now, new Date(2026, 10, 19, 9, 0, 0).getTime(), win),
      ).to.equal("昨天");
      expect(
        relativeTime(now, new Date(2026, 10, 2, 9, 0, 0).getTime(), win),
      ).to.equal("11 月 2 日");
      expect(
        relativeTime(now, new Date(2024, 10, 2, 9, 0, 0).getTime(), win),
      ).to.equal("2024 年 11 月 2 日");
    });
  });

  describe("S2-6.1 / 6.2 新建对话与快捷命令", function () {
    it("未知命令显示内联提示，没有模型时模型按钮直接给配置入口", function () {
      const win = Zotero.getMainWindow();
      const doc: Document = win.document;
      const host = createSidebarHost(doc, { unstyled: true });
      doc.documentElement!.append(host);
      try {
        let opened = 0;
        let configured = 0;
        const render = createComposer(host, {
          onDraft() {},
          onSend() {},
          onStop() {},
          onOpenModelMenu() {
            opened += 1;
          },
          onOpenPreferences() {
            configured += 1;
          },
        });
        render(composerState("/foo", "/foo"));

        const unknown = host.querySelector<HTMLElement>(".zah-unknown-command");
        expect(unknown?.hidden).to.equal(false);
        expect(unknown?.textContent).to.contain("未知命令 /foo");

        const modelButton =
          host.querySelector<HTMLButtonElement>(".zah-model-button");
        expect(modelButton?.disabled).to.equal(false);
        expect(modelButton?.textContent).to.equal("未配置模型，点击配置");
        expect(
          modelButton?.getAttribute("aria-haspopup"),
          "没有模型时仍声明弹出菜单",
        ).to.equal("false");
        modelButton?.click();
        expect(configured, "没有模型时点击没有打开偏好设置").to.equal(1);
        expect(opened, "没有模型时仍弹了空菜单").to.equal(0);
      } finally {
        host.remove();
      }
    });

    it("/new 与未知快捷命令被识别，普通文本原样发送", function () {
      expect(parseSlashCommand("/new")).to.deep.equal({ kind: "new" });
      expect(parseSlashCommand("  /new  ")).to.deep.equal({ kind: "new" });
      expect(parseSlashCommand("/foo")).to.deep.equal({
        kind: "unknown",
        command: "/foo",
      });
      expect(parseSlashCommand("什么是注意力机制？")).to.deep.equal({
        kind: "text",
      });
    });

    it("新建用例：旧对话保留、新对话为空、当前空对话时无操作", function () {
      const asked = conversation("conversation-asked");
      const document = {
        ...emptyConversationDocument(1),
        activeConversationId: asked.id,
        conversations: [asked],
      };

      const fromHeader = newConversation({
        document,
        conversation: asked,
        profileId: "profile-1",
        modelId: "model-1",
      });
      const fromCommand = newConversation({
        document,
        conversation: asked,
        profileId: "profile-1",
        modelId: "model-1",
      });

      expect(fromHeader.created).to.equal(true);
      expect(fromCommand.created).to.equal(true);
      expect(
        fromHeader.document.conversations.find(
          (entry) => entry.id === asked.id,
        ),
      ).to.deep.equal(asked);
      expect(fromHeader.conversation.turns).to.deep.equal([]);
      expect(fromHeader.conversation.title).to.equal("新对话");

      const again = newConversation({
        document: fromHeader.document,
        conversation: fromHeader.conversation,
        profileId: "profile-1",
        modelId: "model-1",
      });
      expect(again.created).to.equal(false);
      expect(again.document).to.equal(fromHeader.document);
    });
  });

  describe("S2-5.1 模型记忆随 PDF 附件文件恢复（重启前状态）", function () {
    afterEach(async function () {
      for (const key of createdKeys.splice(0)) {
        await removeIfPresent(conversationFilePath(key));
      }
    });

    it("当前指针、手动标题、模型记忆与删除标记读回后不变", async function () {
      const key = testKey();
      const older = conversation("conversation-older", {
        currentProfileId: "profile-2",
        modelByProfile: { "profile-1": "model-1", "profile-2": "model-2" },
      });
      const newer = conversation("conversation-newer", {
        updatedAt: 1_700_000_500_000,
        turns: [],
      });
      const recentDeletedAt = Date.now() - 1_000;
      const trashed = conversation("conversation-trashed", {
        deletedAt: recentDeletedAt,
      });

      let document: ConversationDocument = {
        ...emptyConversationDocument(1),
        activeConversationId: newer.id,
        conversations: [older, newer, trashed],
      };
      const renamed = rename({
        document,
        conversationId: newer.id,
        title: "手动标题",
        now: () => 1_700_000_700_000,
      });
      document = switchActive({
        document: renamed,
        profiles: {
          schemaVersion: PROFILES_SCHEMA_VERSION,
          profiles: [
            {
              id: "profile-1",
              name: "配置一",
              baseURL: "http://127.0.0.1:8787/v1",
              keyCipher: "",
              extraParams: {},
            },
            {
              id: "profile-2",
              name: "配置二",
              baseURL: "http://127.0.0.1:8787/v1",
              keyCipher: "",
              extraParams: {},
            },
          ],
          models: {
            "profile-1": [],
            "profile-2": [
              {
                id: "model-2",
                modelName: "seam2-echo",
                multimodal: false,
                showReasoning: true,
                reasoningParams: {},
                isDefault: true,
              },
            ],
          },
        },
        conversationId: older.id,
        lastProfileId: "profile-1",
      });

      await writeConversationDocument(key, document);
      const loaded = await loadConversationDocument(key);

      expect(loaded.status).to.equal("loaded");
      const read = loaded.document!;
      expect(read.activeConversationId).to.equal(older.id);
      const readOlder = read.conversations.find(
        (entry) => entry.id === older.id,
      )!;
      expect(readOlder.currentProfileId).to.equal("profile-2");
      expect(readOlder.modelByProfile["profile-2"]).to.equal("model-2");
      const readNewer = read.conversations.find(
        (entry) => entry.id === newer.id,
      )!;
      expect(readNewer.title).to.equal("手动标题");
      expect(readNewer.titleSource).to.equal("manual");
      expect(
        read.conversations.find((entry) => entry.id === trashed.id)?.deletedAt,
      ).to.equal(recentDeletedAt);
    });

    it("当前对话被移入回收站后，读回文档指向最近更新的未删对话", async function () {
      const key = testKey();
      const current = conversation("conversation-current", {
        updatedAt: 1_700_000_600_000,
      });
      const other = conversation("conversation-other", {
        updatedAt: 1_700_000_300_000,
      });
      const recentDeletedAt = Date.now() - 1_000;
      const document = trashConversation({
        document: {
          ...emptyConversationDocument(1),
          activeConversationId: current.id,
          conversations: [current, other],
        },
        conversationId: current.id,
        profileId: "profile-1",
        modelId: "model-1",
        now: () => recentDeletedAt,
      });

      await writeConversationDocument(key, document);
      const loaded = await loadConversationDocument(key);

      const read = loaded.document!;
      expect(read.activeConversationId).to.equal(other.id);
      expect(
        read.conversations.find((entry) => entry.id === current.id)?.deletedAt,
      ).to.equal(recentDeletedAt);
    });
  });
});
