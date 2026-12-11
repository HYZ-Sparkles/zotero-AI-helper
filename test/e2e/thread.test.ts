// e2e S2-1.1a：真实 Zotero 里的对话区材料条、没说完的一轮的页脚文案与零内容失败的退回。
// 真实停止按钮与 /retry 的现场操作见 stop-retry.test.ts 的侧边栏用例。
// 另锁 `createThread` 的 root 监听注册与 `dispose` 注销成对、`dispose` 收走「回到最新」按钮。
import type {
  AnswerTurn,
  Conversation,
  FullTextEntry,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  loadConversationDocument,
} from "../../src/modules/conversation/store";
import type {
  Model,
  Profile,
  ProfilesDocument,
} from "../../src/modules/profiles/schema";
import {
  PROFILES_SCHEMA_VERSION,
  createModel,
  createProfile,
  emptyProfilesDocument,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import type { SidebarState } from "../../src/modules/ui/state";
import { emptyDraft } from "../../src/modules/draft/draft";
import { deriveSidebarState } from "../../src/modules/ui/state";
import { mountSidebar, type SidebarHandle } from "../../src/modules/ui/sidebar";
import { createThread } from "../../src/modules/ui/thread";
import { buildSystem } from "../../src/modules/pipeline/systemPrompt";
import { ANSWER_SERVER_PORT } from "../../scripts/answerServerPort.mjs";
import { until } from "./harness";
import { createSidebarHost } from "./sidebarHost";

const profile: Profile = {
  id: "profile-thread",
  name: "本地假服务",
  baseURL: "http://127.0.0.1:8787/v1",
  keyCipher: "oskv1:placeholder",
  extraParams: {},
};

const model: Model = {
  id: "model-thread",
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

const SELECTED_TEXT = "注意力机制是一种加权求和方法。";

const FULL_TEXT_HASH = "hash-thread-fulltext";
/**
 * `composeFullText` 的形状：带「第 N 页」行与页间空行。页文本提取出来的尾随换行
 * 留在缓存里，条里显示的是与 system 一致的 trim 后原文。
 */
const FULL_TEXT =
  "第 1 页\n注意力机制最早由机器翻译任务引入。\n\n第 2 页\n随后扩展到视觉任务。\n";

function fullTextsOf(): Record<string, FullTextEntry> {
  return {
    [FULL_TEXT_HASH]: {
      hash: FULL_TEXT_HASH,
      text: FULL_TEXT,
      referenceCount: 1,
    },
  };
}

/** 开了携带全文、又带了选中文字的一轮：回答块里两条折叠条同屏。 */
function fullTextQuestionTurn(): QuestionTurn {
  return {
    ...questionTurn(true, { text: SELECTED_TEXT, pageNumbers: [3] }),
    material: {
      imageHashes: [],
      carryFullText: true,
      fullTextHash: FULL_TEXT_HASH,
      selection: { text: SELECTED_TEXT, pageNumbers: [3] },
    },
  };
}

function questionTurn(
  carryFullText: boolean,
  selection?: { text: string; pageNumbers: number[] },
): QuestionTurn {
  return {
    kind: "question",
    id: "question-1",
    text: "这篇文献的结论是什么？",
    createdAt: 1_700_000_000_000,
    material: {
      imageHashes: [],
      carryFullText,
      ...(selection ? { selection } : {}),
    },
    profileId: profile.id,
    modelId: model.id,
  };
}

function answerTurn(overrides: Partial<AnswerTurn> = {}): AnswerTurn {
  return {
    kind: "answer",
    id: "answer-1",
    content: "结论是注意力机制是一种加权求和方法。",
    status: "ok",
    ...overrides,
  };
}

/** 对话区子元素的类名，用来锁回答块与提问块的块内顺序。 */
function childClassesOf(parent: Element | null): string[] {
  return Array.from(parent?.children ?? []).map((child) => child.className);
}

function conversationOf(
  question: QuestionTurn,
  answer: AnswerTurn | null,
): Conversation {
  return {
    id: "conversation-thread",
    title: "结论",
    titleSource: "temp",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_500,
    carryFullText: question.material.carryFullText,
    currentProfileId: profile.id,
    modelByProfile: { [profile.id]: model.id },
    turns: answer ? [question, answer] : [question],
  };
}

function stateOf(
  conversation: Conversation,
  fullTexts: Record<string, FullTextEntry> = {},
): SidebarState {
  return deriveSidebarState({
    conversation,
    profiles: profilesOf(),
    draft: emptyDraft(),
    notice: null,
    unknownCommand: null,
    images: {},
    fullTexts,
  });
}

interface Probe {
  thread: HTMLElement;
  render(state: SidebarState): void;
  remove(): void;
}

function mountProbe(win: any): Probe {
  const doc: Document = win.document;
  const host = createSidebarHost(doc);
  const thread = doc.createElement("div");
  thread.className = "zah-thread";
  host.append(thread);
  doc.documentElement!.append(host);

  const renderThread = createThread(thread, { backToLatestAnchor: host });
  return {
    thread,
    render(state: SidebarState) {
      renderThread(state);
    },
    remove() {
      host.remove();
    },
  };
}

describe("S2-1.1a 对话区材料条与没说完的一轮的页脚", function () {
  let probe: Probe;

  beforeEach(function () {
    probe = mountProbe(Zotero.getMainWindow());
  });

  afterEach(function () {
    probe.remove();
  });

  it("携带全文的轮次不再在提问块显示任何材料行", function () {
    probe.render(stateOf(conversationOf(questionTurn(true), answerTurn())));

    const question = probe.thread.querySelector(".zah-question");
    expect(childClassesOf(question), "提问块里只剩提问正文").to.deep.equal([
      "zah-question-text",
    ]);
    expect(
      question?.querySelector(".zah-materials, .zah-materials-note"),
      "提问块里仍有材料行",
    ).to.equal(null);
    expect(
      probe.thread.textContent,
      "屏上仍有「携带全文」纯文字",
    ).to.not.contain("携带全文");
  });

  it("没有选中文字的轮次回答块不出现空的材料条", function () {
    probe.render(stateOf(conversationOf(questionTurn(false), answerTurn())));

    expect(
      childClassesOf(probe.thread.querySelector(".zah-answer")),
      "回答块里多了材料条",
    ).to.deep.equal(["zah-answer-body"]);
    expect(probe.thread.querySelector(".zah-materials")).to.equal(null);
    expect(
      probe.thread.querySelector('.zah-materials[data-material="fulltext"]'),
      "没开携带全文的轮次出现了携带全文条",
    ).to.equal(null);
  });

  it("开了携带全文的一轮：回答块顶部是本轮携带全文条，其后才是选中文字条、思考过程条与回答正文", function () {
    const question = fullTextQuestionTurn();
    probe.render(
      stateOf(
        conversationOf(
          question,
          answerTurn({ reasoning: "先看摘要，再给结论。" }),
        ),
        fullTextsOf(),
      ),
    );

    const answer = probe.thread.querySelector(".zah-answer");
    expect(
      childClassesOf(answer),
      "回答块的顺序应是携带全文条、选中文字条、思考过程条、回答正文",
    ).to.deep.equal([
      "zah-materials",
      "zah-materials",
      "zah-reasoning",
      "zah-answer-body",
    ]);
    const bars = Array.from<Element>(
      answer?.querySelectorAll(".zah-materials") ?? [],
    );
    expect(
      bars.map((bar) => bar.getAttribute("data-material")),
      "两条折叠条的先后应是携带全文在前、选中文字在后",
    ).to.deep.equal(["fulltext", "selection"]);

    const fullTextBar = bars[0] as HTMLElement;
    const toggle = fullTextBar.querySelector(".zah-materials-toggle");
    expect(
      toggle?.textContent,
      "折叠态的文案不是「本轮携带全文」，或带上了统计",
    ).to.equal("本轮携带全文");
    expect(
      toggle?.getAttribute("aria-expanded"),
      "携带全文条默认不是折叠态",
    ).to.equal("false");
    const text = fullTextBar.querySelector<HTMLElement>(".zah-materials-text");
    expect(text?.hidden, "折叠态露出了全文正文").to.equal(true);
    expect(
      text?.textContent,
      "展开区不是全文缓存里那份正文的 trim 后原文",
    ).to.equal(fullTextsOf()[FULL_TEXT_HASH].text.trim());
    const injected = buildSystem(
      { title: "注意力机制综述", fullText: FULL_TEXT },
      { carryFullText: true },
    );
    const marker = "文献全文：\n";
    const at = injected.indexOf(marker);
    expect(at, "这一轮的 system 里没有全文段").to.be.at.least(0);
    expect(
      text?.textContent,
      "展开区与这一轮 system 里的全文段不一致",
    ).to.equal(injected.slice(at + marker.length));

    (toggle as HTMLElement).click();
    expect(toggle?.getAttribute("aria-expanded"), "点击后没有展开").to.equal(
      "true",
    );
    expect(text?.hidden, "展开后正文仍隐藏").to.equal(false);
  });

  it("全文指纹指向的条目已被释放时，不渲染空的携带全文条", function () {
    probe.render(stateOf(conversationOf(fullTextQuestionTurn(), answerTurn())));

    expect(
      probe.thread.querySelector('.zah-materials[data-material="fulltext"]'),
      "全文已释放却仍渲染了携带全文条",
    ).to.equal(null);
    expect(
      childClassesOf(probe.thread.querySelector(".zah-answer")),
      "回答块里多了空的携带全文条",
    ).to.deep.equal(["zah-materials", "zah-answer-body"]);
  });

  it("流式开始时携带全文条随回答块立即上屏，不等第一个片段", function () {
    const question = fullTextQuestionTurn();
    const streaming = answerTurn({
      id: "answer-streaming",
      content: "",
      status: "streaming",
    });
    probe.render(stateOf(conversationOf(question, streaming), fullTextsOf()));

    expect(
      childClassesOf(probe.thread.querySelector(".zah-answer")),
      "流式第一帧的回答块里没有携带全文条",
    ).to.deep.equal(["zah-materials", "zah-materials", "zah-answer-body"]);
    expect(
      probe.thread.querySelector('.zah-materials[data-material="fulltext"]'),
      "流式第一帧没有携带全文条",
    ).to.exist;
    expect(
      probe.thread.querySelector(".zah-answer-body")?.textContent,
      "这一帧的回答正文还空着，携带全文条必须已经在屏上",
    ).to.equal("");
  });

  it("流式中的一轮：回答块依次是选中文字条、思考过程条与回答正文", function () {
    const question = questionTurn(false, {
      text: SELECTED_TEXT,
      pageNumbers: [3],
    });
    const streamingState = deriveSidebarState({
      conversation: {
        ...conversationOf(question, null),
        turns: [
          question,
          {
            kind: "answer",
            id: "answer-streaming",
            content: "正在生成的回答",
            reasoning: "正在生成的思考过程",
            status: "streaming",
          },
        ],
      },
      profiles: profilesOf(),
      draft: emptyDraft(),
      notice: null,
      unknownCommand: null,
      images: {},
      fullTexts: {},
    });

    probe.render(streamingState);

    expect(
      childClassesOf(probe.thread),
      "提问块必须排在流式回答之前",
    ).to.deep.equal(["zah-question", "zah-answer"]);
    expect(
      childClassesOf(probe.thread.querySelector(".zah-question")),
      "提问块里只剩提问正文",
    ).to.deep.equal(["zah-question-text"]);
    expect(
      childClassesOf(probe.thread.querySelector(".zah-answer")),
      "回答块的顺序应是选中文字条、思考过程条、回答正文",
    ).to.deep.equal([
      "zah-materials",
      "zah-reasoning zah-reasoning-live",
      "zah-answer-body",
    ]);
    expect(
      probe.thread.querySelector(".zah-question-text")?.textContent,
    ).to.equal(question.text);
    expect(
      probe.thread.querySelector(".zah-materials-toggle")?.textContent,
      "选中文字条的折叠文案变了",
    ).to.equal("选中文字 · 第 3 页");
    expect(probe.thread.textContent).to.contain("思考中…");
  });

  it("停止的一轮页脚排在回答正文之后", function () {
    const question = questionTurn(false, {
      text: SELECTED_TEXT,
      pageNumbers: [3],
    });
    probe.render(
      stateOf(
        conversationOf(
          question,
          answerTurn({
            status: "stopped",
            reasoning: "先看摘要，再给结论。",
            errorText: "连接断开",
          }),
        ),
      ),
    );

    expect(
      childClassesOf(probe.thread.querySelector(".zah-answer")),
      "页脚必须排在回答正文之后",
    ).to.deep.equal([
      "zah-materials",
      "zah-reasoning",
      "zah-answer-body",
      "zah-stopped",
    ]);
  });

  it("连接断开的一轮保留半截正文，页脚给出摘要与两条提示", function () {
    const answer: AnswerTurn = {
      kind: "answer",
      id: "answer-1",
      content: "断流前的半截回答",
      status: "stopped",
      errorText: "连接断开",
    };
    probe.render(stateOf(conversationOf(questionTurn(false), answer)));

    expect(
      probe.thread.querySelector(".zah-answer-body")?.textContent?.trim(),
      "半截正文被页脚替掉了",
    ).to.equal("断流前的半截回答");
    const footer = probe.thread.querySelector<HTMLElement>(".zah-stopped");
    expect(footer, "未渲染页脚").to.exist;
    expect(footer?.textContent).to.contain("回答未完成：连接断开");
    expect(footer?.textContent).to.contain("输入 /retry 可撤回这一轮重发");
    expect(footer?.textContent).to.contain(
      "该模型可能不接受 temperature，可在模型详情里关闭",
    );
  });

  it("用户停止的一轮只说「已停止」，不带提示", function () {
    const answer: AnswerTurn = {
      kind: "answer",
      id: "answer-2",
      content: "半截回答",
      status: "stopped",
    };
    probe.render(stateOf(conversationOf(questionTurn(false), answer)));

    const footer = probe.thread.querySelector<HTMLElement>(".zah-stopped");
    expect(footer?.textContent, "停止的页脚文案不对").to.equal("已停止");
    expect(probe.thread.textContent).not.to.contain("/retry");
  });

  describe("S2-1.1a 经真侧边栏发送一轮", function () {
    this.timeout(30000);

    const ANSWER = "注意力机制是一种加权求和方法。";
    let win: any;
    let body: HTMLElement | null = null;
    let handle: SidebarHandle | null = null;
    let key = "";
    let originalProfiles: ProfilesDocument;
    let originalLastProfileId: string;
    let hadAddonGlobal = false;

    function testKey(): string {
      const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
      let value = "THR";
      while (value.length < 12) {
        value += chars[Math.floor(Math.random() * chars.length)];
      }
      return value;
    }

    /**
     * 真 `fetch` 打真 HTTP：`scripts/e2e.mjs` 在同一端口起了应答服务，先挂 400ms
     * 再发 SSE。脚本化 transport 返回的 promise 在插件侧不会兑现，所以这里不注入。
     * 端口与脚本共用 `scripts/answerServerPort.mjs`。
     */
    const ANSWER_BASE_URL = `http://127.0.0.1:${ANSWER_SERVER_PORT}/v1`;

    function sendQuestion(text: string): void {
      const textarea =
        body!.querySelector<HTMLTextAreaElement>(".zah-textarea");
      expect(textarea, "输入区缺少 textarea").to.exist;
      textarea!.value = text;
      textarea!.dispatchEvent(new win.Event("input", { bubbles: true }));
      const sendButton = body!.querySelector<HTMLButtonElement>(".zah-send");
      expect(sendButton, "输入区缺少发送按钮").to.exist;
      sendButton!.click();
    }

    function mountBody(doc: Document): HTMLElement {
      const host = createSidebarHost(doc);
      const thread = doc.createElement("div");
      thread.className = "zah-thread";
      thread.setAttribute("data-zah", "thread");
      const composer = doc.createElement("div");
      composer.className = "zah-composer";
      composer.setAttribute("data-zah", "composer");
      host.append(thread, composer);
      doc.documentElement!.append(host);
      return host;
    }

    before(async function () {
      win = Zotero.getMainWindow();
      expect(win, "未取到主窗口").to.exist;
      const instance = (Zotero as any).ZoteroAIHelper;
      expect(instance, "插件实例未挂到 Zotero 全局").to.exist;
      hadAddonGlobal = Object.prototype.hasOwnProperty.call(
        globalThis,
        "addon",
      );
      if (!hadAddonGlobal) {
        Object.defineProperty(globalThis, "addon", {
          value: instance,
          configurable: true,
          writable: true,
        });
      }
      originalProfiles = await readProfiles();
      originalLastProfileId = readLastProfileId();

      const sentProfile = createProfile({
        name: "e2e 对话区发送",
        baseURL: ANSWER_BASE_URL,
        keyCipher: "seam2-thread-send",
      });
      const sentModel = createModel({
        modelName: "seam2-echo",
        displayName: "e2e Echo",
      });
      let document = upsertProfile(emptyProfilesDocument(), sentProfile);
      document = upsertModel(document, sentProfile.id, sentModel);
      document = setDefaultModel(document, sentProfile.id, sentModel.id);
      await writeProfiles(document);
      writeLastProfileId(sentProfile.id);
    });

    after(async function () {
      await writeProfiles(originalProfiles);
      writeLastProfileId(originalLastProfileId);
      if (!hadAddonGlobal) {
        Reflect.deleteProperty(globalThis, "addon");
      }
    });

    afterEach(async function () {
      handle?.dispose();
      handle = null;
      body?.remove();
      body = null;
      if (key) {
        await IOUtils.remove(conversationFilePath(key), { ignoreAbsent: true });
        key = "";
      }
      for (const style of Array.from<Element>(
        win.document.querySelectorAll("link[data-zah-style]"),
      )) {
        style.remove();
      }
    });

    it("提问块先于回答上屏，回答完整落盘", async function () {
      key = testKey();
      body = mountBody(win.document as Document);
      handle = await mountSidebar({
        body,
        attachmentKey: key,
        libraryID: Zotero.Libraries.userLibraryID,
        title: "注意力机制综述",
        abstract: "本文综述注意力机制。",
        setHeaderTitle() {},
      });

      const textarea = body.querySelector<HTMLTextAreaElement>(".zah-textarea");
      expect(textarea, "输入区缺少 textarea").to.exist;
      const sendButton = body.querySelector<HTMLButtonElement>(".zah-send");
      expect(sendButton, "输入区缺少发送按钮").to.exist;
      textarea!.value = "什么是注意力机制？";
      textarea!.dispatchEvent(new win.Event("input", { bubbles: true }));
      sendButton!.click();

      await until(
        () => body!.querySelector(".zah-question") !== null,
        "提问没有先进入对话区",
        { timeoutMs: 4000 },
      );
      const threadRoot = body.querySelector<HTMLElement>(".zah-thread");
      expect(
        Array.from(threadRoot!.children).map((child) => child.className),
        "提问块必须排在流式回答之前",
      ).to.deep.equal(["zah-question", "zah-answer"]);
      expect(
        body.querySelector(".zah-question-text")?.textContent,
        "提问正文没有进入对话区",
      ).to.equal("什么是注意力机制？");
      expect(
        body.querySelector(".zah-answer-body")?.textContent?.trim(),
        "回答在提问之后才该到齐",
      ).to.equal("");

      let answerOnScreen = false;
      for (let attempt = 0; attempt < 200 && !answerOnScreen; attempt += 1) {
        answerOnScreen =
          body!.querySelector(".zah-answer-body")?.textContent?.trim() ===
          ANSWER;
        if (!answerOnScreen) {
          await Zotero.Promise.delay(20);
        }
      }
      if (!answerOnScreen) {
        const stored = await loadConversationDocument(key);
        const turns = stored.document?.conversations[0]?.turns ?? [];
        expect.fail(
          `回答没有完整上屏：回答块 ${
            body.querySelector(".zah-answer")?.outerHTML ?? "（无）"
          } / 盘上 ${JSON.stringify(turns[turns.length - 1])}`,
        );
      }

      await until(
        async () => {
          const stored = await loadConversationDocument(key);
          const turns = stored.document?.conversations[0]?.turns ?? [];
          const answer = turns[turns.length - 1];
          return answer?.kind === "answer" && answer.status === "ok";
        },
        "回答没有完整落盘",
        { timeoutMs: 4000 },
      );
      const stored = await loadConversationDocument(key);
      const conversation = stored.document?.conversations[0];
      expect(conversation?.turns[0]).to.deep.include({
        kind: "question",
        text: "什么是注意力机制？",
      });
      expect(conversation?.turns[1]).to.deep.include({
        kind: "answer",
        status: "ok",
        content: ANSWER,
      });
    });

    describe("断流的一轮", function () {
      this.timeout(30000);

      /** `/broken/` 路径推两块正文后直接销毁连接，不发 `[DONE]`。 */
      const BROKEN_BASE_URL = `http://127.0.0.1:${ANSWER_SERVER_PORT}/broken/v1`;
      const BROKEN_TEXT = "断流前的半截回答";

      before(async function () {
        const brokenProfile = createProfile({
          name: "e2e 断流",
          baseURL: BROKEN_BASE_URL,
          keyCipher: "seam2-thread-broken",
        });
        const brokenModel = createModel({
          modelName: "seam2-broken",
          displayName: "e2e 断流",
        });
        let document = upsertProfile(emptyProfilesDocument(), brokenProfile);
        document = upsertModel(document, brokenProfile.id, brokenModel);
        document = setDefaultModel(document, brokenProfile.id, brokenModel.id);
        await writeProfiles(document);
        writeLastProfileId(brokenProfile.id);
      });

      function mountBroken(): Promise<SidebarHandle> {
        return mountSidebar({
          body: body!,
          attachmentKey: key,
          libraryID: Zotero.Libraries.userLibraryID,
          title: "注意力机制综述",
          abstract: "本文综述注意力机制。",
          setHeaderTitle() {},
        });
      }

      it("半截回答留在屏上、页脚说明连接断开，重开仍在，下一次提问回放半截内容", async function () {
        key = testKey();
        body = mountBody(win.document as Document);
        handle = await mountBroken();
        sendQuestion("断流的问题");

        await until(
          () =>
            (
              body!.querySelector(".zah-answer-body")?.textContent ?? ""
            ).includes(BROKEN_TEXT),
          "断流前的半截回答没有上屏",
          { timeoutMs: 4000 },
        );
        await until(
          async () => {
            const stored = await loadConversationDocument(key);
            const turns = stored.document?.conversations[0]?.turns ?? [];
            const answer = turns[turns.length - 1];
            return answer?.kind === "answer" && answer.status === "stopped";
          },
          "断流的一轮没有按 stopped 落盘",
          { timeoutMs: 4000 },
        );

        const stored = await loadConversationDocument(key);
        const settled = stored.document?.conversations[0]?.turns[1] as
          AnswerTurn | undefined;
        expect(settled, "盘上没有这一轮").to.exist;
        expect(settled!.status).to.equal("stopped");
        expect(settled!.content, "半截正文没有落盘").to.equal(BROKEN_TEXT);
        expect(settled!.errorText, "断开的这一轮没有归一化摘要").to.be.a(
          "string",
        );
        expect(settled!.errorText).to.not.equal("");

        expect(
          body.querySelector(".zah-answer-body")?.textContent,
          "半截回答从界面上消失",
        ).to.contain(BROKEN_TEXT);
        const footer = body.querySelector<HTMLElement>(".zah-stopped");
        expect(footer, "断流的一轮没有页脚").to.exist;
        expect(footer!.textContent, "页脚没有说明连接断开").to.contain(
          "回答未完成：",
        );
        expect(footer!.textContent, "页脚缺少归一化摘要").to.contain(
          settled!.errorText!,
        );
        expect(footer!.textContent, "页脚缺少 /retry 提示").to.contain(
          "输入 /retry 可撤回这一轮重发",
        );
        expect(footer!.textContent, "页脚缺少 temperature 提示").to.contain(
          "该模型可能不接受 temperature，可在模型详情里关闭",
        );

        handle!.dispose();
        handle = null;
        body!.remove();
        body = mountBody(win.document as Document);
        handle = await mountBroken();

        await until(
          () => body!.querySelector(".zah-stopped") !== null,
          "重开后没有页脚",
          { timeoutMs: 4000 },
        );
        expect(
          body.querySelector(".zah-answer-body")?.textContent,
          "重开后看不到半截回答",
        ).to.contain(BROKEN_TEXT);
        expect(
          body.querySelector(".zah-stopped")?.textContent,
          "重开后页脚文案不对",
        ).to.contain("回答未完成：");

        // 断流之后的下一次提问：回放的是半截正文，不是归一化摘要。
        sendQuestion("断流之后的下一个问题");
        const lastAnswerBody = () => {
          const bodies =
            body!.querySelectorAll<HTMLElement>(".zah-answer-body");
          return bodies.length >= 2 ? bodies[bodies.length - 1] : null;
        };
        await until(
          () => (lastAnswerBody()?.textContent ?? "").includes(BROKEN_TEXT),
          "断流之后的下一次提问没有把半截内容发回去",
          { timeoutMs: 4000 },
        );
        const replayed = lastAnswerBody()!.textContent ?? "";
        expect(replayed, "回放里没有半截内容").to.contain(BROKEN_TEXT);
        expect(replayed, "归一化摘要被当成模型的发言发了回去").to.not.contain(
          "连接断开",
        );
      });
    });

    describe("一个字都没收到的失败", function () {
      this.timeout(40000);

      /** `/fail/` 一律回 429 与 OpenAI 形状的错误体，摘要归一化为「请求过于频繁」。 */
      const FAIL_BASE_URL = `http://127.0.0.1:${ANSWER_SERVER_PORT}/fail/v1`;
      const FAIL_SUMMARY = "请求过于频繁";

      before(async function () {
        const failProfile = createProfile({
          name: "e2e 限流",
          baseURL: FAIL_BASE_URL,
          keyCipher: "seam2-thread-fail",
        });
        const failModel = createModel({
          modelName: "seam2-fail",
          displayName: "e2e Fail",
        });
        let document = upsertProfile(emptyProfilesDocument(), failProfile);
        document = upsertModel(document, failProfile.id, failModel);
        document = setDefaultModel(document, failProfile.id, failModel.id);
        await writeProfiles(document);
        writeLastProfileId(failProfile.id);
      });

      function mountFail(): Promise<SidebarHandle> {
        return mountSidebar({
          body: body!,
          attachmentKey: key,
          libraryID: Zotero.Libraries.userLibraryID,
          title: "注意力机制综述",
          abstract: "本文综述注意力机制。",
          setHeaderTitle() {},
        });
      }

      it("提问退回输入区、红色通知停留、对话区与落盘都没有新轮", async function () {
        key = testKey();
        body = mountBody(win.document as Document);
        handle = await mountFail();
        sendQuestion("限流的问题");

        await until(
          () => body!.querySelector('.zah-notice[data-kind="danger"]') !== null,
          "失败后没有 danger 通知",
          { timeoutMs: 4000 },
        );
        const textarea =
          body.querySelector<HTMLTextAreaElement>(".zah-textarea");
        expect(textarea, "输入区缺少 textarea").to.exist;
        expect(textarea!.value, "提问没有退回输入区").to.equal("限流的问题");
        const notice = body.querySelector<HTMLElement>(
          '.zah-notice[data-kind="danger"]',
        );
        expect(notice!.hidden, "danger 通知被隐藏了").to.be.false;
        expect(notice!.textContent, "通知缺少归一化摘要").to.contain(
          FAIL_SUMMARY,
        );
        await until(
          () => body!.querySelector(".zah-question") === null,
          "对话区里多了一条出错的提问",
          { timeoutMs: 4000 },
        );

        const stored = await loadConversationDocument(key);
        const turns = (stored.document?.conversations ?? []).flatMap(
          (conversation) => conversation.turns,
        );
        expect(turns, "落盘里多了一轮").to.have.length(0);

        await Zotero.Promise.delay(5000);
        const stillThere = body.querySelector<HTMLElement>(
          '.zah-notice[data-kind="danger"]',
        );
        expect(stillThere, "danger 通知自己消失了").to.exist;
        expect(stillThere!.hidden, "danger 通知 5 秒后被自动收起").to.be.false;

        sendQuestion("限流的问题");
        await until(() => textarea!.value === "", "再按发送没有清空输入区", {
          timeoutMs: 4000,
        });
      });
    });
  });

  describe("W2 监听器注销配对（回归）", function () {
    this.timeout(30000);

    let win: any;

    before(function () {
      win = Zotero.getMainWindow();
      expect(win, "未取到主窗口").to.exist;
    });

    it("createThread 的 dispose 注销全部 root 监听并收走「回到最新」按钮", function () {
      const doc: Document = win.document;
      const anchor = doc.createElement("div");
      anchor.style.position = "relative";
      const root = doc.createElement("div");
      anchor.append(root);
      const added: string[] = [];
      const removed: string[] = [];
      const origAdd = root.addEventListener.bind(root);
      const origRemove = root.removeEventListener.bind(root);
      (root as any).addEventListener = (type: string, ...args: any[]) => {
        added.push(type);
        return (origAdd as any)(type, ...args);
      };
      (root as any).removeEventListener = (type: string, ...args: any[]) => {
        removed.push(type);
        return (origRemove as any)(type, ...args);
      };
      const render = createThread(root, { backToLatestAnchor: anchor });
      expect(typeof render, "渲染函数契约被破坏").to.equal("function");
      expect(typeof render.dispose).to.equal("function");
      expect(added.length, "注册的 root 监听不足 5 个").to.be.at.least(5);
      expect(
        anchor.querySelector(".zah-back-to-latest"),
        "「回到最新」按钮没有挂到传进来的锚点上",
      ).to.exist;
      render.dispose();
      expect(removed.slice().sort(), "注册与注销未配对").to.deep.equal(
        added.slice().sort(),
      );
      expect(
        anchor.querySelector(".zah-back-to-latest"),
        "dispose 后「回到最新」按钮还留在锚点上",
      ).to.not.exist;
    });
  });
});
