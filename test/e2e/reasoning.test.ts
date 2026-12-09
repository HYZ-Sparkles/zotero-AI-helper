// e2e S2-1.1a / S2-1.1b：真实 Zotero 里折叠条的统一样式（思考过程条与选中文字条），
// 以及思考过程条的折叠、状态行（两类 reasoning、停止、usage 时序与缺失降级）。
// 真实流里的 reasoning 时序由 `test/e2e/fakeServer.test.ts`「S2-1.1b 真实流里的思考过程条」覆盖，
// 重启后思考过程仍在没有独立用例，读回由本文件的「S2-1.1b 思考过程随回答持久化」覆盖。
import type {
  AnswerStatus,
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
    fullTexts: {},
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

const SELECTED_TEXT = "注意力机制是一种加权求和方法。";

/** 选中文字提问 + 带思考过程的回答：两条折叠条同屏，折叠态默认收起。 */
function collapseState(
  options: { reasoningText?: string; status?: AnswerStatus } = {},
): SidebarState {
  const question: QuestionTurn = {
    ...questionTurn(),
    material: {
      imageHashes: [],
      carryFullText: false,
      selection: { text: SELECTED_TEXT, pageNumbers: [3] },
    },
  };
  const answer = answerTurn({
    reasoning: options.reasoningText ?? "先看摘要，再给出一句话结论。",
    status: options.status ?? "ok",
  });
  return deriveSidebarState({
    conversation: { ...conversationOf(answer), turns: [question, answer] },
    profiles: profilesOf(),
    draft: emptyDraft(),
    notice: null,
    unknownCommand: null,
    images: {},
    fullTexts: {},
  });
}

function materialsBar(thread: HTMLElement): HTMLElement {
  const bar = thread.querySelector(".zah-materials") as HTMLElement | null;
  expect(bar, "未渲染选中文字条").to.exist;
  return bar as HTMLElement;
}

const FULL_TEXT_HASH = "hash-reasoning-fulltext";

/** 与真全文同一个量级：十几页的正文，展开后必然超过 200px。 */
const FULL_TEXT = Array.from(
  { length: 12 },
  (_, index) =>
    `第 ${index + 1} 页\n${"注意力机制是一种加权求和方法。".repeat(6)}`,
).join("\n\n");

/** 只开携带全文、没有选中文字的一轮：回答块顶部只有携带全文条。 */
function fullTextState(): SidebarState {
  const question: QuestionTurn = {
    ...questionTurn(),
    material: {
      imageHashes: [],
      carryFullText: true,
      fullTextHash: FULL_TEXT_HASH,
    },
  };
  const answer = answerTurn({ reasoning: "先看摘要，再给出一句话结论。" });
  return deriveSidebarState({
    conversation: { ...conversationOf(answer), turns: [question, answer] },
    profiles: profilesOf(),
    draft: emptyDraft(),
    notice: null,
    unknownCommand: null,
    images: {},
    fullTexts: {
      [FULL_TEXT_HASH]: {
        hash: FULL_TEXT_HASH,
        text: FULL_TEXT,
        referenceCount: 1,
      },
    },
  });
}

function fullTextBar(thread: HTMLElement): HTMLElement {
  const bar = thread.querySelector(
    '.zah-materials[data-material="fulltext"]',
  ) as HTMLElement | null;
  expect(bar, "未渲染本轮携带全文条").to.exist;
  return bar as HTMLElement;
}

function fullTextBodyOf(bar: HTMLElement): HTMLElement {
  const text = bar.querySelector(".zah-materials-text") as HTMLElement | null;
  expect(text, "携带全文条缺少正文区").to.exist;
  return text as HTMLElement;
}

function toggleOf(bar: HTMLElement): HTMLElement {
  const toggle = bar.querySelector(
    ".zah-materials-toggle, .zah-reasoning-label",
  ) as HTMLElement | null;
  expect(toggle, "折叠条缺少折叠标签").to.exist;
  return toggle as HTMLElement;
}

function chevronOf(bar: HTMLElement): SVGElement {
  const chevron = bar.querySelector(
    ".zah-materials-toggle > svg, .zah-reasoning-label > svg",
  ) as SVGElement | null;
  expect(chevron, "折叠条缺少箭头").to.exist;
  return chevron as SVGElement;
}

interface CollapseBox {
  height: number;
  border: string;
  radius: string;
  background: string;
  padding: string;
  labelFontSize: string;
  labelLineHeight: string;
}

function collapseBoxOf(win: any, bar: HTMLElement): CollapseBox {
  const style = win.getComputedStyle(bar);
  const label = win.getComputedStyle(toggleOf(bar));
  return {
    height: bar.getBoundingClientRect().height,
    border: `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`,
    radius: style.borderTopLeftRadius,
    background: style.backgroundColor,
    padding: `${style.paddingTop} ${style.paddingLeft} ${style.paddingRight}`,
    labelFontSize: label.fontSize,
    labelLineHeight: label.lineHeight,
  };
}

/** 折叠指向右、展开指向下；过渡期间读到的是中间角度，量之前先关掉。 */
function arrowFacing(win: any, bar: HTMLElement): string {
  const chevron = chevronOf(bar);
  chevron.style.transition = "none";
  const transform = win.getComputedStyle(chevron).transform;
  if (transform === "matrix(0, -1, 1, 0, 0, 0)") {
    return "right";
  }
  if (transform === "none" || transform === "matrix(1, 0, 0, 1, 0, 0)") {
    return "down";
  }
  return transform;
}

function expectProbeEnvironment(doc: Document): void {
  expect(
    doc.compatMode,
    `探针文档不是标准模式：compatMode=${doc.compatMode}`,
  ).to.equal("CSS1Compat");
  const sheet = Array.from(doc.styleSheets).find((candidate) =>
    (candidate.href ?? "").endsWith("/content/sidebar/thread.css"),
  );
  expect(sheet, "产品样式表 thread.css 未载入：主窗口里找不到它").to.exist;
  expect(
    sheet!.cssRules.length,
    "thread.css 没有生效：读不到任何规则",
  ).to.be.above(0);
}

describe("S2-1.1a / S2-1.1b 折叠条、思考过程与用量透明", function () {
  this.timeout(30000);

  describe("S2-1.1a 折叠条统一形态", function () {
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

    it("折叠态的思考过程条与选中文字条是同一个盒子", function () {
      probe.render(collapseState());
      expectProbeEnvironment(win.document);

      const reasoning = collapseBoxOf(win, reasoningBar(probe.thread));
      const materials = collapseBoxOf(win, materialsBar(probe.thread));
      const value = JSON.stringify({ reasoning, materials });

      const answer = probe.thread.querySelector(".zah-answer");
      expect(
        [materialsBar(probe.thread), reasoningBar(probe.thread)].map(
          (bar) => bar.parentElement === answer,
        ),
        `两条折叠条没有落在同一个回答块里 ${value}`,
      ).to.deep.equal([true, true]);
      expect(
        probe.thread.querySelector(".zah-question .zah-materials"),
        "提问块里还有材料条",
      ).to.equal(null);

      expect(
        { ...materials, height: 0 },
        `两条折叠条折叠态不是同一个盒子 ${value}`,
      ).to.deep.equal({ ...reasoning, height: 0 });
      expect(
        Math.abs(materials.height - reasoning.height),
        `两条折叠条的折叠高不一致 ${value}`,
      ).to.be.at.most(0.6);

      expect(reasoning.border, `边框不是 1px hairline ${value}`).to.equal(
        "1px solid rgb(228, 226, 224)",
      );
      expect(reasoning.radius, `圆角不是 r-sm ${value}`).to.equal("4px");
      expect(reasoning.background, `底色不是 bg-subtle ${value}`).to.equal(
        "rgb(246, 245, 244)",
      );
      expect(reasoning.padding, `内距不是 4px 8px ${value}`).to.equal(
        "4px 8px 8px",
      );
      expect(reasoning.labelFontSize, `标签字号不是 12px ${value}`).to.equal(
        "12px",
      );
      expect(reasoning.labelLineHeight, `标签行高不是 1.4 ${value}`).to.equal(
        "16.8px",
      );
      expect(reasoning.height, `折叠高超过一行 ${value}`).to.be.at.most(28);
    });

    it("两条款的箭头都是 12px，折叠指向右、展开指向下", function () {
      probe.render(collapseState());
      expectProbeEnvironment(win.document);

      const bars: Array<[string, HTMLElement]> = [
        ["思考过程条", reasoningBar(probe.thread)],
        ["选中文字条", materialsBar(probe.thread)],
      ];
      for (const [name, bar] of bars) {
        const chevron = win.getComputedStyle(chevronOf(bar));
        expect(chevron.width, `${name}的箭头宽不是 12px`).to.equal("12px");
        expect(chevron.height, `${name}的箭头高不是 12px`).to.equal("12px");
        expect(arrowFacing(win, bar), `${name}折叠时箭头没有指向右`).to.equal(
          "right",
        );

        toggleOf(bar).click();
        expect(arrowFacing(win, bar), `${name}展开时箭头没有指向下`).to.equal(
          "down",
        );
      }
    });

    it("点击整条切换 aria-expanded，折叠文案不变", function () {
      probe.render(collapseState());
      expectProbeEnvironment(win.document);

      const bars: Array<[string, HTMLElement, string]> = [
        ["思考过程条", reasoningBar(probe.thread), "思考过程"],
        ["选中文字条", materialsBar(probe.thread), "选中文字 · 第 3 页"],
      ];
      for (const [name, bar, text] of bars) {
        const toggle = toggleOf(bar);
        expect(
          toggle.getAttribute("aria-expanded"),
          `${name}默认应收起`,
        ).to.equal("false");
        expect(toggle.textContent, `${name}折叠文案变了`).to.equal(text);

        toggle.click();
        expect(
          toggle.getAttribute("aria-expanded"),
          `${name}点击后没展开`,
        ).to.equal("true");
        expect(toggle.textContent, `${name}展开后折叠文案变了`).to.equal(text);

        toggle.click();
        expect(
          toggle.getAttribute("aria-expanded"),
          `${name}再点没收起`,
        ).to.equal("false");
      }
    });
  });

  describe("S2-1.1a 本轮携带全文条", function () {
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

    it("展开后是 12px / 1.6 行高的原文，超过 200px 在框内滚动", function () {
      probe.render(fullTextState());
      expectProbeEnvironment(win.document);

      const bar = fullTextBar(probe.thread);
      const text = fullTextBodyOf(bar);
      toggleOf(bar).click();
      expect(text.hidden, "展开后正文仍隐藏").to.equal(false);

      const style = win.getComputedStyle(text);
      const value = JSON.stringify({
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        padding: style.padding,
        background: style.backgroundColor,
        whiteSpace: style.whiteSpace,
        overflowY: style.overflowY,
        clientHeight: text.clientHeight,
        scrollHeight: text.scrollHeight,
      });
      expect(style.fontSize, `正文字号不是 12px ${value}`).to.equal("12px");
      expect(style.lineHeight, `正文行高不是 1.6 ${value}`).to.equal("19.2px");
      expect(style.padding, `正文带了内距 ${value}`).to.equal("0px");
      expect(style.backgroundColor, `正文带了底色 ${value}`).to.equal(
        "rgba(0, 0, 0, 0)",
      );
      expect(style.whiteSpace, `正文不保留换行 ${value}`).to.equal("pre-wrap");
      expect(style.overflowY, `正文没有内滚 ${value}`).to.equal("auto");
      expect(
        text.clientHeight,
        `正文高度没有封顶在 200px ${value}`,
      ).to.be.at.most(200);
      expect(
        text.scrollHeight,
        `正文没有超出可视区，量不出内滚 ${value}`,
      ).to.be.above(text.clientHeight);
      expect(text.textContent, "展开区不是该轮注入的全文原文").to.equal(
        FULL_TEXT,
      );
    });

    it("展开区自己滚动，不带动对话区", function () {
      probe.render(fullTextState());
      expectProbeEnvironment(win.document);

      probe.thread.scrollTop = 0;
      const text = fullTextBodyOf(fullTextBar(probe.thread));
      toggleOf(fullTextBar(probe.thread)).click();
      text.scrollTop = text.scrollHeight;

      const value = JSON.stringify({
        textScrollTop: text.scrollTop,
        threadScrollTop: probe.thread.scrollTop,
      });
      expect(text.scrollTop, `展开区不能内滚 ${value}`).to.be.above(0);
      expect(
        probe.thread.scrollTop,
        `展开区内滚带动了对话区 ${value}`,
      ).to.equal(0);
    });
  });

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
          fullTexts: {},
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
