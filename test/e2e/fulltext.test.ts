// e2e S2-4：真实 Zotero 里的携带全文开关、全文落盘与扫描版拒绝的开关注册点。
// 真实阅读器的页文本提取、缓存不重提与纯图片页拒绝由 `test/e2e/fulltextReader.test.ts`
// 「S2-1.3 / 4.1 / 4.2 真实阅读器的携带全文」覆盖。
import type {
  Conversation,
  ConversationDocument,
} from "../../src/modules/conversation/schema";
import { setCarryFullText } from "../../src/modules/conversation/service";
import {
  cacheFullText,
  composeFullText,
  conversationFullText,
  extractFullText,
  registerFullTextReference,
  releaseFullTextReferences,
} from "../../src/modules/materials/fullTextCache";
import {
  emptyConversationDocument,
  loadConversationDocument,
  removeConversationDocument,
  writeConversationDocument,
} from "../../src/modules/conversation/store";
import { createComposer } from "../../src/modules/ui/composer";
import { emptyDraft } from "../../src/modules/draft/draft";
import type { SidebarState } from "../../src/modules/ui/state";

const KEY_CHARS = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
const createdKeys: string[] = [];

const PAGE_TEXTS = {
  1: "第一页正文：引言。",
  2: "SEAM2-FULLTEXT-7Q 第二页正文：注意力机制最早由机器翻译引入。",
  3: "第三页正文：随后扩展到视觉与语音任务。",
};

function testKey(): string {
  let key = "FTX";
  while (key.length < 8) {
    key += KEY_CHARS[Math.floor(Math.random() * KEY_CHARS.length)];
  }
  createdKeys.push(key);
  return key;
}

function fullText(): string {
  return composeFullText(PAGE_TEXTS);
}

function conversationFixture(
  overrides: Partial<Conversation> = {},
): Conversation {
  return {
    id: "conversation-fulltext",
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

function pdfDocument(pages: Record<number, string[]>) {
  const pageNumbers = Object.keys(pages).map((page) => Number(page));
  return {
    numPages: Math.max(0, ...pageNumbers),
    getPage(pageNumber: number) {
      const items = pages[pageNumber];
      if (!items) {
        return Promise.reject(new Error("page unavailable"));
      }
      return Promise.resolve({
        getTextContent() {
          return Promise.resolve({
            items: items.map((str) => ({ str, hasEOL: true })),
          });
        },
      });
    },
  };
}

function composerState(carryFullText: boolean): SidebarState {
  return {
    conversation: {
      id: "conversation-fulltext",
      title: "对话",
      carryFullText,
    },
    turns: [],
    composer: {
      draft: emptyDraft(),
      streaming: false,
      sendEnabled: false,
      unknownCommand: null,
    },
    models: {
      current: {
        profileId: "profile-1",
        profileName: "本地假服务",
        modelId: "model-1",
        modelName: "seam2-echo",
        showReasoning: true,
        multimodal: false,
      },
      configured: true,
    },
    notice: null,
    usage: {
      hasUsage: false,
      cachedPercent: null,
      contextPercent: null,
      tokensText: "",
    },
    needsProfileSetup: false,
  };
}

describe("S2-4 携带全文", function () {
  this.timeout(30000);

  let win: Window;

  before(function () {
    const main = Zotero.getMainWindow();
    expect(main, "未取到主窗口").to.exist;
    win = main as Window;
  });

  after(async function () {
    for (const key of createdKeys) {
      await removeConversationDocument(key);
    }
    createdKeys.length = 0;
  });

  describe("S2-4 输入区开关", function () {
    function mountComposer(
      carryFullText: boolean,
      handlers: { setCarryFullText?: (next: boolean) => void } = {},
    ): HTMLElement {
      const host = win.document.createElement("div");
      win.document.documentElement!.append(host);
      const render = createComposer(host, {
        onDraft() {},
        onSend() {},
        onStop() {},
        ...handlers,
      });
      render(composerState(carryFullText));
      return host;
    }

    it("开关状态来自对话，点击后把相反值交给用例", function () {
      const calls: boolean[] = [];
      const host = mountComposer(false, {
        setCarryFullText: (next) => calls.push(next),
      });
      try {
        const toggle = host.querySelector<HTMLButtonElement>(
          ".zah-fulltext-toggle",
        );
        expect(toggle, "输入区缺少携带全文开关").to.exist;
        expect(toggle?.getAttribute("aria-checked")).to.equal("false");
        expect(toggle?.textContent).to.contain("携带全文");

        toggle?.click();
        expect(calls).to.deep.equal([true]);
      } finally {
        host.remove();
      }
    });

    it("对话已开启时开关显示为打开，再点击交回关闭", function () {
      const calls: boolean[] = [];
      const host = mountComposer(true, {
        setCarryFullText: (next) => calls.push(next),
      });
      try {
        const toggle = host.querySelector<HTMLButtonElement>(
          ".zah-fulltext-toggle",
        );
        expect(toggle?.getAttribute("aria-checked")).to.equal("true");
        toggle?.click();
        expect(calls).to.deep.equal([false]);
      } finally {
        host.remove();
      }
    });
  });

  describe("S2-4.1 / 4.2 整篇提取", function () {
    it("按页提取全文，页码从 1 起并保留页边界", async function () {
      const material = await extractFullText(
        pdfDocument({
          1: [PAGE_TEXTS[1]],
          2: [PAGE_TEXTS[2]],
          3: [PAGE_TEXTS[3]],
        }),
      );

      expect(material?.text).to.equal(fullText());
      expect(material?.hash).to.match(/^[0-9a-f]{32}$/);
    });

    it("扫描版或没有文本层时提取结果为空，开关不会被打开", async function () {
      expect(await extractFullText(pdfDocument({ 1: [], 2: [] }))).to.equal(
        null,
      );
      expect(await extractFullText(null)).to.equal(null);

      const applied = setCarryFullText({
        document: emptyConversationDocument(1),
        conversation: conversationFixture(),
        carryFullText: true,
      });
      expect(applied.document.fullTexts).to.equal(undefined);
    });
  });

  describe("S2-4.1 缓存与引用", function () {
    it("开关与全文落盘后重新读取仍在，后续提问直接复用", async function () {
      const key = testKey();
      const conversation = conversationFixture();
      const material = { hash: "hash-seam2-fulltext", text: fullText() };
      const applied = setCarryFullText({
        document: {
          ...emptyConversationDocument(1),
          activeConversationId: conversation.id,
          conversations: [conversation],
        },
        conversation,
        carryFullText: true,
        fullText: material,
        now: () => 3,
      });
      await writeConversationDocument(key, applied.document);

      const reloaded = await loadConversationDocument(key);
      expect(reloaded.status).to.equal("loaded");
      const stored = reloaded.document as ConversationDocument;
      expect(stored.conversations[0]?.carryFullText).to.equal(true);
      expect(stored.fullTexts?.["hash-seam2-fulltext"].text).to.equal(
        fullText(),
      );
      expect(
        conversationFullText(stored, stored.conversations[0]),
      ).to.deep.equal(material);
    });

    it("同一内容只存一份，提问累加引用，彻底删除后条目消失", function () {
      const document = cacheFullText(
        {
          ...emptyConversationDocument(1),
          conversations: [conversationFixture()],
        },
        { hash: "hash-seam2-refs", text: fullText() },
      );
      const once = registerFullTextReference(document, "hash-seam2-refs");
      const twice = registerFullTextReference(once, "hash-seam2-refs");

      expect(Object.keys(twice.fullTexts ?? {})).to.deep.equal([
        "hash-seam2-refs",
      ]);
      expect(twice.fullTexts?.["hash-seam2-refs"].referenceCount).to.equal(2);

      const released = releaseFullTextReferences(twice, [
        "hash-seam2-refs",
        "hash-seam2-refs",
      ]);
      expect(released.fullTexts?.["hash-seam2-refs"]).to.equal(undefined);
    });
  });
});
