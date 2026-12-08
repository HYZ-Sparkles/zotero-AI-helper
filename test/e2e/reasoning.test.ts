// e2e S2-1.1b：真实 Zotero 里的思考过程条折叠与状态行（两类 reasoning、停止、usage 时序与缺失降级）。
// 真实流里的 reasoning 时序由 `test/e2e/fakeServer.test.ts`「S2-1.1b 真实流里的思考过程条」覆盖，
// 重启后思考过程仍在没有独立用例，读回由本文件的「S2-1.1b 思考过程随回答持久化」覆盖。
import type {
  AnswerTurn,
  Conversation,
  ConversationDocument,
  QuestionTurn,
  Usage,
} from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  emptyConversationDocument,
  loadConversationDocument,
  writeConversationDocument,
} from "../../src/modules/conversation/store";
import type {
  Model,
  Profile,
  ProfilesDocument,
} from "../../src/modules/profiles/schema";
import { PROFILES_SCHEMA_VERSION } from "../../src/modules/profiles/schema";
import type { SidebarState } from "../../src/modules/ui/state";
import { ask, beginTurn } from "../../src/modules/conversation/service";
import { emptyDraft } from "../../src/modules/draft/draft";
import { deriveSidebarState } from "../../src/modules/ui/state";
import { createComposer } from "../../src/modules/ui/composer";
import { createThread } from "../../src/modules/ui/thread";
import { createSidebarHost } from "./sidebarHost";

const STYLE_SHEETS = [
  "tokens.css",
  "base.css",
  "thread.css",
  "composer.css",
  "menus.css",
  "answer.css",
];

const profile: Profile = {
  id: "profile-reasoning",
  name: "本地假服务",
  baseURL: "http://127.0.0.1:8787/v1",
  keyCipher: "oskv1:placeholder",
  extraParams: {},
};

const model: Model = {
  id: "model-reasoning",
  modelName: "seam2-echo",
  displayName: "思考过程模型",
  contextWindow: 128000,
  multimodal: false,
  showReasoning: true,
  reasoningParams: {},
  isDefault: true,
};

function profilesOf(): ProfilesDocument {
  return {
    schemaVersion: PROFILES_SCHEMA_VERSION,
    profiles: [profile],
    models: { [profile.id]: [model] },
  };
}

function questionTurn(): QuestionTurn {
  return {
    kind: "question",
    id: "question-1",
    text: "什么是注意力机制？",
    createdAt: 1_700_000_000_000,
    material: { imageHashes: [], carryFullText: false },
    profileId: profile.id,
    modelId: model.id,
  };
}

const USAGE: Usage = {
  prompt: 1200,
  completion: 34,
  total: 1234,
  cached: 1024,
  contextWindow: 128000,
};

function answerTurn(overrides: Partial<AnswerTurn> = {}): AnswerTurn {
  return {
    kind: "answer",
    id: "answer-1",
    content: "注意力机制是一种加权求和方法。",
    status: "ok",
    ...overrides,
  };
}

function conversationOf(answer: AnswerTurn): Conversation {
  return {
    id: "conversation-reasoning",
    title: "注意力机制",
    titleSource: "temp",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_500,
    carryFullText: false,
    currentProfileId: profile.id,
    modelByProfile: { [profile.id]: model.id },
    turns: [questionTurn(), answer],
  };
}

function stateOf(
  answer: AnswerTurn | null,
  options: {
    showReasoning?: boolean;
    contextWindow?: number | null;
    streamingReasoning?: string;
  } = {},
): SidebarState {
  const nextModel: Model = {
    ...model,
    showReasoning: options.showReasoning ?? true,
  };
  if (options.contextWindow === null) {
    delete nextModel.contextWindow;
  } else if (options.contextWindow !== undefined) {
    nextModel.contextWindow = options.contextWindow;
  }
  const streaming = options.streamingReasoning !== undefined;
  const base = conversationOf(answer ?? answerTurn());
  const conversation = streaming
    ? conversationOf(
        answerTurn({
          content: "半截回答",
          reasoning: options.streamingReasoning,
          status: "streaming",
        }),
      )
    : answer
      ? base
      : { ...base, turns: [] };
  return deriveSidebarState({
    conversation,
    profiles: {
      schemaVersion: PROFILES_SCHEMA_VERSION,
      profiles: [profile],
      models: { [profile.id]: [nextModel] },
    },
    draft: emptyDraft(),
    notice: null,
    unknownCommand: null,
    images: {},
  });
}

interface Probe {
  thread: HTMLElement;
  composer: HTMLElement;
  render(state: SidebarState): void;
  remove(): void;
}

function mountProbe(win: any): Probe {
  const doc: Document = win.document;
  const host = createSidebarHost(doc, { unstyled: true });
  host.style.cssText =
    "position:fixed;top:0;left:-2000px;width:372px;height:600px;display:flex;flex-direction:column;";
  const wrap = doc.createElement("div");
  wrap.className = "zah-thread-wrap";
  const thread = doc.createElement("div");
  thread.className = "zah-thread";
  thread.setAttribute("data-zah", "thread");
  wrap.append(thread);
  const composer = doc.createElement("div");
  composer.className = "zah-composer";
  composer.setAttribute("data-zah", "composer");
  host.append(wrap, composer);
  doc.documentElement!.append(host);

  const renderThread = createThread(thread);
  const renderComposer = createComposer(composer, {
    onDraft() {},
    onSend() {},
    onStop() {},
  });
  return {
    thread,
    composer,
    render(state: SidebarState) {
      renderThread(state);
      renderComposer(state);
    },
    remove() {
      host.remove();
    },
  };
}

function reasoningBar(thread: HTMLElement): HTMLElement {
  const bar = thread.querySelector(".zah-reasoning") as HTMLElement | null;
  expect(bar, "未渲染思考过程条").to.exist;
  return bar as HTMLElement;
}

function labelOf(bar: HTMLElement): HTMLElement {
  const label = bar.querySelector(".zah-reasoning-label") as HTMLElement | null;
  expect(label, "思考过程条缺少折叠标签").to.exist;
  return label as HTMLElement;
}

function bodyOf(bar: HTMLElement): HTMLElement {
  return bar.querySelector(".zah-reasoning-body") as HTMLElement;
}

function statusText(probe: Probe): string {
  return (probe.composer.querySelector(".zah-status") as HTMLElement)
    .textContent as string;
}

async function ensureStyles(doc: Document): Promise<void> {
  const instance = (Zotero as any).ZoteroAIHelper;
  const addonRef = instance.data.config.addonRef;
  await Promise.all(
    STYLE_SHEETS.map((sheet) => {
      if (doc.querySelector(`link[data-zah-reasoning="${sheet}"]`)) {
        return Promise.resolve();
      }
      const link = doc.createElement("link");
      link.rel = "stylesheet";
      link.href = `chrome://${addonRef}/content/sidebar/${sheet}`;
      link.setAttribute("data-zah-reasoning", sheet);
      return new Promise<void>((resolve) => {
        link.addEventListener("load", () => resolve(), { once: true });
        link.addEventListener("error", () => resolve(), { once: true });
        doc.documentElement!.append(link);
      });
    }),
  );
}

describe("S2-1.1b 思考过程与用量透明", function () {
  this.timeout(30000);

  describe("S2-1.1b 思考过程条", function () {
    this.timeout(30000);

    let win: any;
    let probe: Probe;

    before(async function () {
      win = Zotero.getMainWindow();
      expect(win, "未取到主窗口").to.exist;
      await ensureStyles(win.document);
      await Zotero.Promise.delay(100);
    });

    beforeEach(function () {
      probe = mountProbe(win);
    });

    afterEach(function () {
      probe.remove();
    });

    it("流式中默认展开，标签为「思考中…」", function () {
      probe.render(stateOf(null, { streamingReasoning: "先看摘要再看结论。" }));

      const bar = reasoningBar(probe.thread);
      expect(bar.classList.contains("zah-reasoning-live")).to.equal(true);
      expect(labelOf(bar).textContent).to.contain("思考中…");
      expect(labelOf(bar).getAttribute("aria-expanded")).to.equal("true");
      expect(bodyOf(bar).hidden).to.equal(false);
      expect(bodyOf(bar).textContent).to.equal("先看摘要再看结论。");
    });

    it("正常完成后自动收起", function () {
      probe.render(stateOf(null, { streamingReasoning: "先看摘要。" }));
      probe.render(stateOf(answerTurn({ reasoning: "先看摘要再看结论。" })));

      const bar = reasoningBar(probe.thread);
      expect(labelOf(bar).textContent).to.contain("思考过程");
      expect(labelOf(bar).getAttribute("aria-expanded")).to.equal("false");
      expect(bodyOf(bar).hidden).to.equal(true);
    });

    it("用户在流式中手动收起后，完成时保持用户选择", function () {
      probe.render(stateOf(null, { streamingReasoning: "先看摘要。" }));
      labelOf(reasoningBar(probe.thread)).click();
      expect(
        labelOf(reasoningBar(probe.thread)).getAttribute("aria-expanded"),
      ).to.equal("false");

      probe.render(stateOf(answerTurn({ reasoning: "先看摘要再看结论。" })));

      expect(
        labelOf(reasoningBar(probe.thread)).getAttribute("aria-expanded"),
      ).to.equal("false");
    });

    it("用户手动展开已完成的思考过程条后，重渲染仍保持展开", function () {
      probe.render(stateOf(answerTurn({ reasoning: "先看摘要再看结论。" })));
      labelOf(reasoningBar(probe.thread)).click();
      expect(
        labelOf(reasoningBar(probe.thread)).getAttribute("aria-expanded"),
      ).to.equal("true");

      probe.render(stateOf(answerTurn({ reasoning: "先看摘要再看结论。" })));

      expect(
        labelOf(reasoningBar(probe.thread)).getAttribute("aria-expanded"),
      ).to.equal("true");
    });

    it("键盘 Enter 可以切换展开状态", function () {
      probe.render(stateOf(answerTurn({ reasoning: "先看摘要再看结论。" })));
      labelOf(reasoningBar(probe.thread)).dispatchEvent(
        new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );

      expect(
        labelOf(reasoningBar(probe.thread)).getAttribute("aria-expanded"),
      ).to.equal("true");
    });

    it("停止的一轮显示「思考过程 · 已停止」且页脚只说「已停止」", function () {
      probe.render(
        stateOf(
          answerTurn({
            reasoning: "被停止前的思考过程。",
            content: "半截回答",
            status: "stopped",
          }),
        ),
      );

      const bar = reasoningBar(probe.thread);
      expect(labelOf(bar).textContent).to.equal("思考过程 · 已停止");
      expect(labelOf(bar).getAttribute("aria-expanded")).to.equal("true");
      expect(probe.thread.querySelector(".zah-stopped")?.textContent).to.equal(
        "已停止",
      );
    });

    it("模型关闭显示思考过程时不渲染思考过程条", function () {
      probe.render(
        stateOf(answerTurn({ reasoning: "这段思考过程不应显示。" }), {
          showReasoning: false,
        }),
      );

      expect(probe.thread.querySelector(".zah-reasoning")).to.equal(null);
      expect(probe.thread.textContent).not.to.contain("这段思考过程不应显示");
    });

    it("没有 reasoning 的回答不渲染空思考过程条", function () {
      probe.render(stateOf(answerTurn()));

      expect(probe.thread.querySelector(".zah-reasoning")).to.equal(null);
    });
  });

  describe("状态行", function () {
    this.timeout(30000);

    let win: any;
    let probe: Probe;

    before(async function () {
      win = Zotero.getMainWindow();
      await ensureStyles(win.document);
      await Zotero.Promise.delay(100);
    });

    beforeEach(function () {
      probe = mountProbe(win);
    });

    afterEach(function () {
      probe.remove();
    });

    it("显示缓存命中、上下文窗口占用与绝对数", function () {
      probe.render(stateOf(answerTurn({ usage: USAGE })));

      expect(statusText(probe)).to.equal("缓存 85% · 上下文 1% · 1K/128K");
    });

    it("无 usage 时留空但保留高度", function () {
      probe.render(stateOf(answerTurn()));

      const status = probe.composer.querySelector(".zah-status") as HTMLElement;
      expect(status.textContent).to.equal("");
      expect(status.getBoundingClientRect().height).to.be.at.least(20);
    });

    it("窗口未知时只显示可得的绝对数", function () {
      probe.render(
        stateOf(answerTurn({ usage: { ...USAGE, contextWindow: undefined } }), {
          contextWindow: null,
        }),
      );

      expect(statusText(probe)).to.equal("缓存 85% · 1K");
      expect(statusText(probe)).not.to.contain("?");
    });

    it("没有 cached 字段时不显示缓存命中", function () {
      probe.render(
        stateOf(
          answerTurn({
            usage: {
              prompt: 800,
              completion: 20,
              total: 820,
              contextWindow: 128000,
            },
          }),
        ),
      );

      expect(statusText(probe)).to.equal("上下文 0.6% · 820/128K");
    });
  });

  describe("S2-1.1b 思考过程随回答持久化", function () {
    this.timeout(30000);

    const createdKeys: string[] = [];

    function testKey(): string {
      const chars = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";
      let key = "RSN";
      while (key.length < 8) {
        key += chars[Math.floor(Math.random() * chars.length)];
      }
      createdKeys.push(key);
      return key;
    }

    afterEach(async function () {
      for (const key of createdKeys.splice(0)) {
        await IOUtils.remove(conversationFilePath(key), { ignoreAbsent: true });
      }
    });

    it("重新读取 PDF 附件文件后思考过程与用量仍在，并渲染出可展开的思考过程条", async function () {
      const key = testKey();
      const answer = answerTurn({
        reasoning: "先看摘要，再给出一句话结论。",
        usage: USAGE,
      });
      const document: ConversationDocument = {
        ...emptyConversationDocument(Zotero.Libraries.userLibraryID),
        activeConversationId: "conversation-reasoning",
        conversations: [conversationOf(answer)],
      };
      await writeConversationDocument(key, document);

      const reloaded = await loadConversationDocument(key);
      const restored = reloaded.document!.conversations[0];
      expect(reloaded.status).to.equal("loaded");
      expect(restored.turns[1]).to.deep.equal(answer);

      const win = Zotero.getMainWindow();
      const probe = mountProbe(win);
      try {
        const state = deriveSidebarState({
          conversation: restored,
          profiles: profilesOf(),
          draft: emptyDraft(),
          notice: null,
          unknownCommand: null,
          images: {},
        });
        probe.render(state);

        const bar = reasoningBar(probe.thread);
        expect(bodyOf(bar).textContent).to.equal(
          "先看摘要，再给出一句话结论。",
        );
        expect(statusText(probe)).to.equal("缓存 85% · 上下文 1% · 1K/128K");
      } finally {
        probe.remove();
      }
    });
  });

  describe("S2-1.1b 两类 reasoning 字段在真实 Zotero 里归一化", function () {
    function streamOf(payloads: unknown[]): Response {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start(controller: ReadableStreamDefaultController) {
          for (const payload of payloads) {
            controller.enqueue(
              encoder.encode(`data: ${JSON.stringify(payload)}\n\n`),
            );
          }
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }

    function chunk(delta: object, extra: object = {}): object {
      return {
        choices: [{ index: 0, delta, finish_reason: null }],
        ...extra,
      };
    }

    it("同流双字段只消费锁定的首个非空字段，usage 取尾 chunk", async function () {
      const served = streamOf([
        chunk({ reasoning_content: "第一份思考过程" }),
        chunk({ reasoning: "不应重复出现" }),
        chunk({ content: "正文" }),
        {
          choices: [],
          usage: {
            prompt_tokens: 1200,
            completion_tokens: 34,
            total_tokens: 1234,
            prompt_tokens_details: { cached_tokens: 1024 },
          },
        },
      ]);

      const begun = beginTurn({
        conversation: {
          id: "conversation-ask",
          title: "注意力机制",
          titleSource: "temp",
          createdAt: 1,
          updatedAt: 1,
          carryFullText: false,
          currentProfileId: profile.id,
          modelByProfile: { [profile.id]: model.id },
          turns: [],
        },
        text: "什么是注意力机制？",
        profile,
        model,
      });
      const result = await ask({
        conversation: begun.conversation,
        profile,
        model,
        apiKey: "test-key",
        attachment: { title: "注意力机制综述", abstract: "摘要。" },
        transport: async () => served,
      });

      expect(result.answer.reasoning).to.equal("第一份思考过程");
      expect(result.answer.content).to.equal("正文");
      expect(result.answer.usage?.cached).to.equal(1024);
      expect(result.answer.usage?.contextWindow).to.equal(128000);
    });
  });
});
