// e2e S2-9：在真实 Zotero 主窗口里量 320 / 372 / 620 三档布局、跟随与键盘行为。
// reduced-motion 由 `test/e2e/inputEvents.test.ts`「S2-9.5 强制 reduced-motion 后的回到最新」覆盖；
// 像素级视觉、动效手感与 header 换行不作验收口径。
import { createComposer } from "../../src/modules/ui/composer";
import { emptyDraft, withText } from "../../src/modules/draft/draft";
import { createThread } from "../../src/modules/ui/thread";
import type { SidebarState } from "../../src/modules/ui/state";
import { createSidebarHost } from "./sidebarHost";

const WIDTHS = [320, 372, 620];

const STYLE_SHEETS = [
  "tokens.css",
  "base.css",
  "thread.css",
  "composer.css",
  "menus.css",
  "answer.css",
];

const FILLER = Array.from(
  { length: 18 },
  (_, index) => `第 ${index + 1} 段补充说明，用于把对话区撑到可滚动的长度。`,
).join("\n\n");

const ANSWER = [
  "文献用 `h = 8` 个并行头，每头维度 $d_k = 64$。",
  "",
  "### 计算量",
  "",
  "| 组件 | 复杂度 | 说明 |",
  "| --- | --- | --- |",
  "| 自注意力 | $O(n^2 d)$ | 序列越长越贵 |",
  "",
  "```python",
  "attention = softmax(q @ k.T / sqrt(d_k)) @ v  # 长行用于触发横向滚动",
  "```",
  "",
  "$$\\mathrm{MultiHead}(Q,K,V) = \\mathrm{Concat}(\\mathrm{head}_1,\\dots,\\mathrm{head}_h)W^O$$",
  "",
  "> 引用一句用作行高与竖线检查。",
  "",
  "- 列表项一",
  "- 列表项二",
  "",
  FILLER,
].join("\n");

function pluginAddonRef(): string {
  const instance = (Zotero as any).ZoteroAIHelper;
  expect(instance, "插件实例未挂到 Zotero 全局").to.exist;
  return instance.data.config.addonRef;
}

interface Probe {
  host: HTMLElement;
  thread: HTMLElement;
  composer: HTMLElement;
  sends: () => number;
  render(state: SidebarState): void;
  remove(): void;
}

function panelState(draft: string, streaming = false): SidebarState {
  const typed = withText(emptyDraft(), draft);
  return {
    conversation: {
      id: "conversation-layout",
      title: "布局探针",
      carryFullText: false,
    },
    turns: [
      {
        kind: "question",
        id: "question-1",
        text: "多头注意力里每头的维度是多少？请给出复杂度与公式。",
        selection: null,
        images: [],
        carryFullText: false,
      },
      {
        kind: "answer",
        id: "answer-1",
        content: ANSWER,
        status: "ok",
        errorText: null,
        reasoning: { text: "先看文献的公式定义。", state: "done" },
      },
    ],
    composer: {
      draft: typed,
      streaming,
      sendEnabled: !streaming && typed.text.trim().length > 0,
      unknownCommand: null,
    },
    models: {
      current: {
        profileId: "profile-layout",
        profileName: "本地假服务",
        modelId: "model-layout",
        modelName: "seam2-echo",
        showReasoning: true,
        multimodal: false,
      },
      configured: true,
    },
    notice: null,
    usage: {
      hasUsage: true,
      cachedPercent: 94,
      contextPercent: 9.9,
      tokensText: "103K/1.0M",
    },
    needsProfileSetup: false,
  };
}

function mountProbe(win: any, width: number): Probe {
  const doc: Document = win.document;
  const host = createSidebarHost(doc, { unstyled: true });
  host.style.cssText = `position:fixed;top:0;left:-${width + 200}px;width:${width}px;height:600px;display:flex;flex-direction:column;`;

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

  let sends = 0;
  const renderThread = createThread(thread);
  const renderComposer = createComposer(composer, {
    onDraft() {},
    onSend() {
      sends += 1;
    },
    onStop() {},
  });

  return {
    host,
    thread,
    composer,
    sends: () => sends,
    render(state: SidebarState) {
      renderThread(state);
      renderComposer(state);
    },
    remove() {
      host.remove();
    },
  };
}

function ensureStyles(doc: Document): Promise<void> {
  const addonRef = pluginAddonRef();
  const loads = STYLE_SHEETS.map((sheet) => {
    if (doc.querySelector(`link[data-zah-layout="${sheet}"]`)) {
      return Promise.resolve();
    }
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.href = `chrome://${addonRef}/content/sidebar/${sheet}`;
    link.setAttribute("data-zah-layout", sheet);
    const loaded = new Promise<void>((resolve) => {
      link.addEventListener("load", () => resolve(), { once: true });
      link.addEventListener("error", () => resolve(), { once: true });
    });
    doc.documentElement!.append(link);
    return loaded;
  });
  return Promise.all(loads).then(() => undefined);
}

function rectOf(element: Element): DOMRect {
  return element.getBoundingClientRect();
}

function distanceToBottom(element: HTMLElement): number {
  return element.scrollHeight - element.scrollTop - element.clientHeight;
}

async function waitForBottom(win: any, element: HTMLElement): Promise<void> {
  const deadline = Date.now() + 5000;
  while (distanceToBottom(element) >= 2) {
    if (Date.now() > deadline) {
      throw new Error(
        `平滑回底未完成：距底 ${Math.round(distanceToBottom(element))}px`,
      );
    }
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) {
          return;
        }
        done = true;
        resolve();
      };
      try {
        win.requestAnimationFrame(finish);
      } catch {
        finish();
      }
      win.setTimeout(finish, 50);
    });
  }
}

describe("S2-9.3 / 9.5 侧边栏布局与键盘", function () {
  this.timeout(30000);

  let win: any;

  before(async function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    await ensureStyles(win.document);
    await Zotero.Promise.delay(100);
  });

  for (const width of WIDTHS) {
    it(`${width}px 下不横向溢出，代码、表格与公式各自滚动`, function () {
      const probe = mountProbe(win, width);
      try {
        probe.render(panelState(""));
        const threadRect = rectOf(probe.thread);
        const overflowing = Array.from<Element>(
          probe.thread.querySelectorAll("*"),
        )
          .filter(
            (node) =>
              rectOf(node).right > threadRect.right + 1 ||
              node.scrollWidth > node.clientWidth + 1,
          )
          .slice(0, 8)
          .map((node) => ({
            tag: node.tagName,
            cls: String(node.className).slice(0, 60),
            right: Math.round(rectOf(node).right),
            scrollWidth: node.scrollWidth,
            clientWidth: node.clientWidth,
          }));
        const layoutMeasure = `对话区横向溢出 ${JSON.stringify({
          width,
          threadScrollWidth: probe.thread.scrollWidth,
          threadClientWidth: probe.thread.clientWidth,
          threadRight: Math.round(threadRect.right),
          overflowing,
        })}`;

        expect(probe.host.scrollWidth, "侧边栏横向溢出").to.be.at.most(
          probe.host.clientWidth + 1,
        );
        expect(probe.thread.scrollWidth, layoutMeasure).to.be.at.most(
          probe.thread.clientWidth + 1,
        );

        const scrollers = probe.thread.querySelectorAll(
          "pre, table, .zah-md-scroll, .katex-display",
        );
        expect(scrollers.length, "示例回答未渲染出排版元素").to.be.at.least(4);
        for (const element of Array.from<Element>(scrollers)) {
          const rect = rectOf(element);
          expect(
            rect.right,
            `${element.tagName} 超出对话区右边界`,
          ).to.be.at.most(threadRect.right + 1);
        }

        const status = probe.composer.querySelector(".zah-status");
        expect(status, "状态行缺失").to.exist;
        expect(
          Math.round(rectOf(status as Element).height),
          "状态行折行",
        ).to.be.at.most(20);
      } finally {
        probe.remove();
      }
    });
  }

  it("未配置模型时底行文案不被截断，指引可读完", function () {
    for (const width of [320, 372]) {
      const probe = mountProbe(win, width);
      try {
        const state = panelState("");
        state.models = { current: null, configured: false };
        probe.render(state);
        const button =
          probe.composer.querySelector<HTMLElement>(".zah-model-button")!;
        expect(button, `${width}px 缺少模型按钮`).to.exist;
        expect(
          button.textContent,
          `${width}px 空态文案没有说明可点击`,
        ).to.equal("未配置模型，点击配置");
        // 空态文案是操作指引：允许折行，否则窄栏会变成「未配置模型，点击…」。
        expect(
          win.getComputedStyle(button).whiteSpace,
          `${width}px 空态按钮仍禁止折行，长文案会被省略号截断`,
        ).to.equal("normal");
        expect(
          button.scrollWidth,
          `${width}px 空态文案被截断：scrollWidth=${button.scrollWidth} clientWidth=${button.clientWidth}`,
        ).to.be.at.most(button.clientWidth + 1);
        expect(
          rectOf(button).right,
          `${width}px 空态按钮越出输入区`,
        ).to.be.at.most(rectOf(probe.composer).right + 1);
      } finally {
        probe.remove();
      }
    }
  });

  it("textarea 随输入增高到上限后自身滚动", function () {
    const probe = mountProbe(win, 372);
    try {
      probe.render(panelState("一行输入草稿"));
      const textarea = probe.composer.querySelector(
        "textarea",
      ) as HTMLTextAreaElement;
      expect(textarea).to.exist;
      const initialHeight = Math.round(rectOf(textarea).height);
      expect(initialHeight, "未量到初始高度").to.be.above(0);
      expect(initialHeight, "初始高度已到上限").to.be.below(160);

      const lines = (count: number) =>
        Array.from({ length: count }, (_, i) => `第 ${i + 1} 行`).join("\n");
      probe.render(panelState(lines(14)));
      const grownHeight = Math.round(rectOf(textarea).height);
      expect(grownHeight, "多行输入未撑高 textarea").to.be.above(initialHeight);
      expect(grownHeight, "textarea 未停在 160px 上限").to.equal(160);
      expect(textarea.scrollHeight).to.be.above(textarea.clientHeight);
      expect(textarea.classList.contains("zah-textarea-at-max")).to.equal(true);

      probe.render(panelState(lines(30)));
      expect(Math.round(rectOf(textarea).height)).to.equal(grownHeight);
      expect(textarea.scrollHeight).to.be.above(textarea.clientHeight);
    } finally {
      probe.remove();
    }
  });

  it("Enter 发送、Shift+Enter 与输入法期间不发送、空输入不动作", function () {
    const probe = mountProbe(win, 372);
    try {
      const textarea = probe.composer.querySelector(
        "textarea",
      ) as HTMLTextAreaElement;
      const keydown = (init: any) =>
        textarea.dispatchEvent(
          new win.KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
            ...init,
          }),
        );

      probe.render(panelState("有内容"));
      keydown({});
      expect(probe.sends(), "Enter 未发送").to.equal(1);

      keydown({ shiftKey: true });
      expect(probe.sends(), "Shift+Enter 不该发送").to.equal(1);

      keydown({ isComposing: true });
      expect(probe.sends(), "输入法组合期间不该发送").to.equal(1);

      probe.render(panelState("   "));
      keydown({});
      expect(probe.sends(), "空输入不该发送").to.equal(1);
    } finally {
      probe.remove();
    }
  });

  it("上翻停止跟随并露出回到最新，点击后平滑回底", async function () {
    const probe = mountProbe(win, 372);
    try {
      probe.render(panelState(""));
      probe.thread.scrollTop = probe.thread.scrollHeight;

      expect(distanceToBottom(probe.thread), "首屏未贴到底部").to.be.below(1);

      probe.thread.dispatchEvent(
        new win.WheelEvent("wheel", { bubbles: true }),
      );
      probe.thread.scrollTop = 0;
      probe.thread.dispatchEvent(new win.Event("scroll"));

      const backToLatest = probe.thread.parentElement?.querySelector(
        ".zah-back-to-latest",
      ) as HTMLButtonElement | null;
      expect(backToLatest, "回到最新按钮缺失").to.exist;
      expect(backToLatest!.hidden, "上翻后未露出回到最新").to.equal(false);

      probe.render(panelState(""));
      expect(probe.thread.scrollTop, "渲染把用户的位置拉走了").to.equal(0);

      const expectedTarget = probe.thread.scrollHeight;
      const originalScrollTo = probe.thread.scrollTo.bind(probe.thread);
      let smoothTarget: number | null = null;
      let smoothBehavior = "";
      (probe.thread as any).scrollTo = (options: any) => {
        smoothTarget = options?.top ?? null;
        smoothBehavior = options?.behavior ?? "";
        return originalScrollTo({ ...options, behavior: "auto" });
      };

      backToLatest!.click();
      await waitForBottom(win, probe.thread);
      expect(smoothBehavior, "回到最新未请求平滑滚动").to.equal("smooth");
      expect(smoothTarget, "平滑滚动目标不是底部").to.equal(expectedTarget);
      expect(backToLatest!.hidden, "回底后按钮未隐藏").to.equal(true);
      expect(distanceToBottom(probe.thread), "回底后仍不在底部").to.be.below(2);
    } finally {
      probe.remove();
    }
  });
});
