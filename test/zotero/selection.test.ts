// Seam 2a：真实 Zotero 主窗口里的草稿选中文字 chip、材料条与提问上下文。
// 收起面板后展开、输入框聚焦、真实划选、流式中划选与重启恢复见文末「需手工」与
// docs/agents/seam2-runbook.md。
import {
  createSelectionMaterial,
  selectionQuestionContext,
} from "../../src/modules/context/materials";
import {
  emptyDraft,
  withSelection,
  type Draft,
  type Selection,
} from "../../src/modules/draft/draft";
import { createComposer } from "../../src/modules/ui/composer";
import {
  mountPanel,
  panelFor,
  type PanelHandle,
} from "../../src/modules/ui/panel";
import { createThread } from "../../src/modules/ui/thread";
import type { PanelState } from "../../src/modules/ui/state";

const SELECTED_TEXT = "注意力机制是一种加权求和方法。";
const PAGE_3_TEXT = "第三页正文：注意力机制最早由机器翻译任务引入。";

function material(text = SELECTED_TEXT, pageLabels = [3]): Selection {
  const created = createSelectionMaterial(text, pageLabels, {
    3: PAGE_3_TEXT,
    4: "第四页正文：随后扩展到视觉任务。",
  });
  if (!created) {
    throw new Error("选段材料构造失败");
  }
  return created;
}

function panelState(
  selection: { text: string; pageLabels: number[] } | null,
  draft: Draft = emptyDraft(),
): PanelState {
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
        selection,
        images: [],
        carryFullText: false,
      },
      {
        kind: "answer",
        id: "answer-selection",
        content: "这段讲的是加权求和。",
        status: "ok",
        errorText: null,
        reasoning: null,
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
  render(state: PanelState): void;
  remove(): void;
}

function mountProbe(win: any): Probe {
  const doc: Document = win.document;
  const body = doc.createElement("div");
  body.setAttribute("data-type", "body");

  const host = doc.createElement("div");
  host.className = "zah-panel";
  const thread = doc.createElement("div");
  thread.className = "zah-thread";
  thread.setAttribute("data-zah", "thread");
  const composer = doc.createElement("div");
  composer.className = "zah-composer";
  composer.setAttribute("data-zah", "composer");
  host.append(thread, composer);
  body.append(host);
  doc.documentElement.append(body);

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
    render(state: PanelState) {
      renderThread(state);
      renderComposer(state);
    },
    remove() {
      body.remove();
    },
  };
}

/** 真实面板要挂在一个 data-zah 容器里；放在离屏区域避免影响其它用例。 */
function mountBody(win: any): HTMLElement {
  const doc: Document = win.document;
  const host = doc.createElement("div");
  host.className = "zah-panel";
  host.style.cssText =
    "position:fixed;top:0;left:-2000px;width:372px;height:600px;";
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
  doc.documentElement.append(host);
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

describe("划选「问 AI」的草稿材料", function () {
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

  it("草稿选段显示页码 chip，移除后变回通用提问", function () {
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

  it("一条草稿只有一段选段，新选段替换旧选段", function () {
    probe.render(panelState(null, draftWith(material())));
    probe.render(
      panelState(null, draftWith(material("随后扩展到视觉任务。", [4]))),
    );

    expect(
      probe.composer.querySelectorAll(".zah-selection-chip").length,
    ).to.equal(1);
    expect(chipLabel(probe)).to.contain("第 4 页");
  });

  it("发送后草稿清空，chip 消失", function () {
    probe.render(panelState(null, draftWith(material())));
    expect(chipRow(probe).hidden).to.equal(false);

    probe.render(panelState(null, emptyDraft()));

    expect(chipRow(probe).hidden).to.equal(true);
  });

  it("提问上下文只固定选段与页码，页全文不随提问存档", function () {
    const context = selectionQuestionContext(material(), false);

    expect(context.selection).to.deep.equal({
      text: SELECTED_TEXT,
      pageLabels: [3],
    });
    expect(Object.keys(context.selection ?? {})).to.deep.equal([
      "text",
      "pageLabels",
    ]);
    expect(context.carryFullText).to.equal(false);
  });

  it("线程里的材料条展开后才显示选中原文", function () {
    probe.render(
      panelState({ text: SELECTED_TEXT, pageLabels: [3] }, emptyDraft()),
    );

    const toggle = probe.thread.querySelector<HTMLElement>(
      ".zah-materials-toggle",
    );
    const text = probe.thread.querySelector<HTMLElement>(".zah-materials-text");
    expect(toggle, "未渲染材料条").to.exist;
    expect(text, "未渲染选中原文").to.exist;
    expect(toggle?.getAttribute("aria-expanded")).to.equal("false");
    expect(toggle?.textContent).to.contain("选中文字 · 第 3 页");
    expect(text?.hidden).to.equal(true);

    toggle?.click();

    expect(toggle?.getAttribute("aria-expanded")).to.equal("true");
    expect(text?.hidden).to.equal(false);
    expect(text?.textContent).to.equal(SELECTED_TEXT);
  });

  it("没有选段的提问不显示材料条", function () {
    probe.render(panelState(null));

    expect(probe.thread.querySelector(".zah-materials")).to.equal(null);
  });

  it("划选入口把选中文字放进已挂载面板的草稿，清空后 chip 消失", async function () {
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
    let handle: PanelHandle | null = null;
    try {
      handle = await mountPanel({
        body: mounted,
        attachmentKey: `ZAHSEL${Date.now().toString(36).toUpperCase()}`,
        libraryID: 1,
        title: "注意力机制综述",
        abstract: "本文综述注意力机制。",
        setHeaderTitle() {},
      });

      const panel = panelFor(mounted);
      expect(panel, "挂载后取不到面板入口").to.exist;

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
      for (const style of Array.from(
        win.document.querySelectorAll("link[data-zah-style]"),
      )) {
        style.remove();
      }
      if (!hadAddonGlobal) {
        Reflect.deleteProperty(globalThis, "addon");
      }
    }
  });

  // 真实划选、宿主面板收起状态、焦点与重启无法在一个 suite 内制造，
  // 步骤与证据位置见 docs/agents/seam2-runbook.md。
  describe("需手工验收（Seam 2b）", function () {
    it("点击「问 AI」后收起的右侧栏展开、AI Helper 激活、输入框聚焦且不自动发送", function () {
      this.skip();
    });

    it("chip 显示的页码与划选页一致，跨页选段显示所有涉及页", function () {
      this.skip();
    });

    it("流式回答中再次划选只替换未发送草稿，不打断当前回答", function () {
      this.skip();
    });

    it("重启 Zotero 后历史提问的选段材料条与请求材料一致", function () {
      this.skip();
    });
  });
});
