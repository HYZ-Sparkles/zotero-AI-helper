// e2e S2-2.3：真实 Zotero 主窗口里的输入草稿选中文字 chip、材料条与提问材料。
// 收起后展开、输入区聚焦、真实划选与流式中再次划选由 `test/e2e/selectionChain.test.ts`
// 「S2-2.1–2.6 / 1.2 划选「问 AI」全链路」覆盖。
import {
  createSelectionMaterial,
  selectionQuestionMaterial,
} from "../../src/modules/materials/materials";
import {
  emptyDraft,
  withSelection,
  type Draft,
  type Selection,
} from "../../src/modules/draft/draft";
import { createComposer } from "../../src/modules/ui/composer";
import {
  mountSidebar,
  sidebarFor,
  type SidebarHandle,
} from "../../src/modules/ui/sidebar";
import { createThread } from "../../src/modules/ui/thread";
import type { SidebarState } from "../../src/modules/ui/state";
import { createSidebarHost } from "./sidebarHost";

const SELECTED_TEXT = "注意力机制是一种加权求和方法。";
const PAGE_3_TEXT = "第三页正文：注意力机制最早由机器翻译任务引入。";

function material(text = SELECTED_TEXT, pageNumbers = [3]): Selection {
  const created = createSelectionMaterial(text, pageNumbers, {
    3: PAGE_3_TEXT,
    4: "第四页正文：随后扩展到视觉任务。",
  });
  if (!created) {
    throw new Error("选中文字材料构造失败");
  }
  return created;
}

function panelState(
  selection: { text: string; pageNumbers: number[] } | null,
  draft: Draft = emptyDraft(),
): SidebarState {
  return {
    conversation: {
      id: "conversation-selection",
      title: "选中文字提问",
      carryFullText: false,
    },
    turns: [
      {
        kind: "question",
        id: "question-selection",
        text: "这段说的什么？",
        images: [],
      },
      {
        kind: "answer",
        id: "answer-selection",
        content: "这段讲的是加权求和。",
        status: "ok",
        errorText: null,
        reasoning: null,
        selection,
        carryFullText: false,
        fullText: null,
      },
    ],
    composer: {
      draft,
      streaming: false,
      sendEnabled: false,
      unknownCommand: null,
    },
    models: {
      current: {
        profileId: "profile-selection",
        profileName: "本地假服务",
        modelId: "model-selection",
        modelName: "seam2-echo",
        showReasoning: false,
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

interface Probe {
  body: HTMLElement;
  thread: HTMLElement;
  composer: HTMLElement;
  removals: () => number;
  render(state: SidebarState): void;
  remove(): void;
}

function mountProbe(win: any): Probe {
  const doc: Document = win.document;
  const body = doc.createElement("div");
  body.setAttribute("data-type", "body");

  const host = createSidebarHost(doc, { unstyled: true });
  const thread = doc.createElement("div");
  thread.className = "zah-thread";
  thread.setAttribute("data-zah", "thread");
  const composer = doc.createElement("div");
  composer.className = "zah-composer";
  composer.setAttribute("data-zah", "composer");
  host.append(thread, composer);
  body.append(host);
  doc.documentElement!.append(body);

  const renderThread = createThread(thread);
  let removals = 0;
  const renderComposer = createComposer(composer, {
    onDraft() {},
    onSend() {},
    onStop() {},
    onRemoveSelection() {
      removals += 1;
    },
  });

  return {
    body,
    thread,
    composer,
    removals: () => removals,
    render(state: SidebarState) {
      renderThread(state);
      renderComposer(state);
    },
    remove() {
      body.remove();
    },
  };
}

/** 真实侧边栏要挂在一个 data-zah 容器里；放在离屏区域避免影响其它用例。 */
function mountBody(win: any): HTMLElement {
  const doc: Document = win.document;
  const host = createSidebarHost(doc);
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
  return host;
}

function chipLabel(probe: Probe): string {
  return (
    probe.composer.querySelector(".zah-selection-chip-label")?.textContent ?? ""
  );
}

function chipRow(probe: Probe): HTMLElement {
  const row = probe.composer.querySelector<HTMLElement>(".zah-chips");
  expect(row, "未渲染选中 chip 行").to.exist;
  return row as HTMLElement;
}

function draftWith(selection: Selection | null): Draft {
  return withSelection(emptyDraft(), selection);
}

describe("S2-2.3 划选「问 AI」的输入草稿材料", function () {
  this.timeout(30000);

  let win: any;
  let probe: Probe;

  beforeEach(function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    probe = mountProbe(win);
  });

  afterEach(function () {
    probe.remove();
  });

  it("输入草稿选中文字显示页码 chip，移除后变回通用提问", function () {
    probe.render(panelState(null, draftWith(material())));
    expect(chipRow(probe).hidden).to.equal(false);
    expect(chipLabel(probe)).to.contain("选中文字 · 第 3 页");
    expect(
      probe.composer
        .querySelector(".zah-selection-chip")
        ?.getAttribute("title"),
    ).to.contain(SELECTED_TEXT);

    probe.composer
      .querySelector<HTMLElement>(".zah-selection-chip-remove")
      ?.click();
    expect(probe.removals(), "移除按钮没有回调输入层").to.equal(1);

    probe.render(panelState(null, draftWith(null)));
    expect(chipRow(probe).hidden).to.equal(true);
  });

  it("一条输入草稿只有一段选中文字，新的替换旧的", function () {
    probe.render(panelState(null, draftWith(material())));
    probe.render(
      panelState(null, draftWith(material("随后扩展到视觉任务。", [4]))),
    );

    expect(
      probe.composer.querySelectorAll(".zah-selection-chip").length,
    ).to.equal(1);
    expect(chipLabel(probe)).to.contain("第 4 页");
  });

  it("发送后输入草稿清空，chip 消失", function () {
    probe.render(panelState(null, draftWith(material())));
    expect(chipRow(probe).hidden).to.equal(false);

    probe.render(panelState(null, emptyDraft()));

    expect(chipRow(probe).hidden).to.equal(true);
  });

  it("提问材料只固定选中文字与页码，页文本不随提问存档", function () {
    const questionMaterial = selectionQuestionMaterial(material(), false);

    expect(questionMaterial.selection).to.deep.equal({
      text: SELECTED_TEXT,
      pageNumbers: [3],
    });
    expect(Object.keys(questionMaterial.selection ?? {})).to.deep.equal([
      "text",
      "pageNumbers",
    ]);
    expect(questionMaterial.carryFullText).to.equal(false);
  });

  it("对话区里的材料条展开后才显示选中原文", function () {
    probe.render(
      panelState({ text: SELECTED_TEXT, pageNumbers: [3] }, emptyDraft()),
    );

    const answer = probe.thread.querySelector(".zah-answer");
    expect(answer, "未渲染回答块").to.exist;
    const toggle = answer?.querySelector<HTMLElement>(".zah-materials-toggle");
    const text = answer?.querySelector<HTMLElement>(".zah-materials-text");
    expect(toggle, "未在回答块里渲染材料条").to.exist;
    expect(text, "未渲染选中原文").to.exist;
    expect(toggle?.getAttribute("aria-expanded")).to.equal("false");
    expect(toggle?.textContent).to.contain("选中文字 · 第 3 页");
    expect(text?.hidden).to.equal(true);

    toggle?.click();

    expect(toggle?.getAttribute("aria-expanded")).to.equal("true");
    expect(text?.hidden).to.equal(false);
    expect(text?.textContent).to.equal(SELECTED_TEXT);
  });

  it("没有选中文字的提问不显示材料条", function () {
    probe.render(panelState(null));

    expect(probe.thread.querySelector(".zah-materials")).to.equal(null);
    expect(
      probe.thread.querySelector(".zah-answer")?.firstElementChild?.className,
      "回答块顶部应是回答正文",
    ).to.equal("zah-answer-body");
  });

  it("划选入口把选中文字放进已挂载侧边栏的输入草稿，清空后 chip 消失", async function () {
    const hadAddonGlobal = Object.prototype.hasOwnProperty.call(
      globalThis,
      "addon",
    );
    if (!hadAddonGlobal) {
      Object.defineProperty(globalThis, "addon", {
        value: (Zotero as any).ZoteroAIHelper,
        configurable: true,
        writable: true,
      });
    }
    const mounted = mountBody(win);
    let handle: SidebarHandle | null = null;
    try {
      handle = await mountSidebar({
        body: mounted,
        attachmentKey: `ZAHSEL${Date.now().toString(36).toUpperCase()}`,
        libraryID: 1,
        title: "注意力机制综述",
        abstract: "本文综述注意力机制。",
        setHeaderTitle() {},
      });

      const panel = sidebarFor(mounted);
      expect(panel, "挂载后取不到侧边栏入口").to.exist;

      panel!.setDraftSelection(material());

      const chip = mounted.querySelector<HTMLElement>(".zah-selection-chip");
      expect(chip, "划选后输入区没有选中文字 chip").to.exist;
      expect(
        mounted.querySelector(".zah-selection-chip-label")?.textContent,
      ).to.contain("选中文字 · 第 3 页");

      panel!.setDraftSelection(null);

      const row = mounted.querySelector<HTMLElement>(".zah-chips");
      expect(row?.hidden, "清空选中文字后 chip 行仍显示").to.equal(true);
    } finally {
      handle?.dispose();
      mounted.remove();
      for (const style of Array.from<Element>(
        win.document.querySelectorAll("link[data-zah-style]"),
      )) {
        style.remove();
      }
      if (!hadAddonGlobal) {
        Reflect.deleteProperty(globalThis, "addon");
      }
    }
  });
});
