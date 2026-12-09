// e2e S2-9：在真实 Zotero 主窗口里量 320 / 372 / 620 三档布局、跟随与键盘行为。
// reduced-motion 由 `test/e2e/inputEvents.test.ts`「S2-9.5 强制 reduced-motion 后的回到最新」覆盖；
// 像素级视觉、动效手感与 header 换行不作验收口径。
import { createComposer } from "../../src/modules/ui/composer";
import { emptyDraft, withText } from "../../src/modules/draft/draft";
import { createThread } from "../../src/modules/ui/thread";
import type { SidebarState, TurnView } from "../../src/modules/ui/state";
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
        images: [],
      },
      {
        kind: "answer",
        id: "answer-1",
        content: ANSWER,
        status: "ok",
        errorText: null,
        reasoning: { text: "先看文献的公式定义。", state: "done" },
        selection: null,
        carryFullText: false,
        fullText: null,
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

function expectProbeEnvironment(
  doc: Document,
  width: number,
  host: HTMLElement,
  thread: HTMLElement,
): void {
  expect(
    doc.compatMode,
    `探针文档不是标准模式：compatMode=${doc.compatMode}`,
  ).to.equal("CSS1Compat");
  for (const sheet of ["base.css", "thread.css"]) {
    const loaded = Array.from(doc.styleSheets).find((candidate) =>
      (candidate.href ?? "").endsWith(`/content/sidebar/${sheet}`),
    );
    expect(loaded, `产品样式表 ${sheet} 未载入：主窗口里找不到它`).to.exist;
    expect(
      loaded!.cssRules.length,
      `${sheet} 没有生效：读不到任何规则`,
    ).to.be.above(0);
  }
  expect(
    host.clientWidth,
    `探针宽度不是目标档位：host.clientWidth=${host.clientWidth} 目标=${width}`,
  ).to.equal(width);
  expect(
    Math.round(rectOf(thread).width),
    `对话区没有铺满探针宽度：${Math.round(rectOf(thread).width)} 目标=${width}`,
  ).to.equal(width);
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

const UNBREAKABLE = "A".repeat(200);

const JITTER_QUESTION =
  "多头注意力里每头的维度是多少？请给出复杂度与公式，并说明为什么这样选。";

const JITTER_REASONING = Array.from(
  { length: 14 },
  (_, index) => `第 ${index + 1} 步：先确认符号，再代入维度。`,
).join("\n");

const OVERLONG_REASONING = [UNBREAKABLE, JITTER_REASONING].join("\n");

function jitterTurns(turns: number, reasoning: string): TurnView[] {
  return Array.from({ length: turns }, (_, index): TurnView[] => [
    {
      kind: "question",
      id: `question-${index + 1}`,
      text: JITTER_QUESTION,
      images: [],
    },
    {
      kind: "answer",
      id: `answer-${index + 1}`,
      content: "注意力机制是一种加权求和方法。",
      status: "ok",
      errorText: null,
      reasoning: { text: reasoning, state: "done" },
      selection: null,
      carryFullText: false,
      fullText: null,
    },
  ]).flat();
}

function jitterState(turns: number, reasoning: string): SidebarState {
  const state = panelState("");
  state.turns = jitterTurns(turns, reasoning);
  return state;
}

/** 正常完成的一轮思考过程默认收起，要量正文几何得先点开。 */
function expandReasoning(thread: HTMLElement): HTMLElement {
  const label = thread.querySelector(".zah-reasoning-label") as HTMLElement;
  expect(label, "未渲染思考过程条").to.exist;
  label.click();
  const body = thread.querySelector(".zah-reasoning-body") as HTMLElement;
  expect(body, "未渲染思考过程正文").to.exist;
  expect(body.hidden, "点击思考过程条后正文仍收起").to.equal(false);
  return body;
}

/** 正文盒子越出对话区就会被 .zah-answer 的 overflow-x: clip 裁掉，量 scrollWidth 看不出来。 */
function expectInsideThread(
  node: HTMLElement,
  thread: HTMLElement,
  measured: string,
): void {
  const threadRect = rectOf(thread);
  const rect = rectOf(node);
  expect(rect.right, `越出对话区右边界 ${measured}`).to.be.at.most(
    threadRect.right + 0.5,
  );
  expect(rect.left, `越出对话区左边界 ${measured}`).to.be.at.least(
    threadRect.left - 0.5,
  );
}

function contentWidths(thread: HTMLElement): {
  answerBody: number;
  question: number;
  thread: number;
} {
  const answerBody = thread.querySelector(".zah-answer-body") as HTMLElement;
  const question = thread.querySelector(".zah-question") as HTMLElement;
  expect(answerBody, "未渲染回答正文").to.exist;
  expect(question, "未渲染提问块").to.exist;
  return {
    answerBody: answerBody.clientWidth,
    question: question.clientWidth,
    thread: thread.clientWidth,
  };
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

  describe("对话区宽度抖动", function () {
    it("思考过程正文里的超长不换行串只在该正文内部滚动", function () {
      const probe = mountProbe(win, 372);
      try {
        probe.render(jitterState(1, OVERLONG_REASONING));
        expectProbeEnvironment(win.document, 372, probe.host, probe.thread);

        const bar = probe.thread.querySelector(".zah-reasoning") as HTMLElement;
        expect(bar, "未渲染思考过程条").to.exist;
        const body = expandReasoning(probe.thread);
        body.scrollTop = 40;
        const measured = JSON.stringify({
          bodyScrollWidth: body.scrollWidth,
          bodyClientWidth: body.clientWidth,
          bodyScrollHeight: body.scrollHeight,
          bodyClientHeight: body.clientHeight,
          bodyScrollTop: body.scrollTop,
          bodyRight: Math.round(rectOf(body).right),
          threadRight: Math.round(rectOf(probe.thread).right),
          threadScrollWidth: probe.thread.scrollWidth,
          threadClientWidth: probe.thread.clientWidth,
        });

        expect(
          win.getComputedStyle(body).overflowY,
          `思考过程正文不是纵向滚动容器 ${measured}`,
        ).to.equal("auto");
        expect(
          body.scrollHeight,
          `思考过程正文没超过高度上限，量不到纵向滚动 ${measured}`,
        ).to.be.above(body.clientHeight);
        expect(body.scrollTop, `思考过程正文滚不动 ${measured}`).to.be.above(0);
        expect(
          body.scrollWidth,
          `思考过程正文横向溢出 ${measured}`,
        ).to.be.at.most(body.clientWidth);
        expect(probe.thread.scrollWidth, `对话区横向溢出 ${measured}`).to.equal(
          probe.thread.clientWidth,
        );
        expectInsideThread(body, probe.thread, measured);
        expect(
          win.getComputedStyle(bar).minWidth,
          `思考过程条没有最小宽度约束 ${measured}`,
        ).to.equal("0px");
        expect(
          win.getComputedStyle(body).minWidth,
          `思考过程正文没有最小宽度约束 ${measured}`,
        ).to.equal("0px");
      } finally {
        probe.remove();
      }
    });

    it("对话区预留稳定的滚动条槽位，纵向滚动条不改变内容宽度", function () {
      const probe = mountProbe(win, 372);
      const doc = win.document as Document;
      const control = doc.createElement("div");
      try {
        control.style.cssText =
          "position:fixed;left:-2000px;top:0;width:200px;height:100px;overflow-y:scroll;";
        const filler = doc.createElement("div");
        filler.style.height = "500px";
        control.append(filler);
        doc.documentElement!.append(control);

        probe.render(jitterState(1, JITTER_REASONING));
        expectProbeEnvironment(win.document, 372, probe.host, probe.thread);
        const collapsed = contentWidths(probe.thread);
        expect(
          probe.thread.scrollHeight,
          `少量内容已经出了纵向滚动条，量不到出现前后的差：scrollHeight=${probe.thread.scrollHeight} clientHeight=${probe.thread.clientHeight}`,
        ).to.be.at.most(probe.thread.clientHeight);

        probe.render(jitterState(12, JITTER_REASONING));
        const scrolling = contentWidths(probe.thread);
        expect(
          probe.thread.scrollHeight,
          `大量内容没出纵向滚动条，量不到出现前后的差：scrollHeight=${probe.thread.scrollHeight} clientHeight=${probe.thread.clientHeight}`,
        ).to.be.above(probe.thread.clientHeight);

        const scrollbarWidth = control.offsetWidth - control.clientWidth;
        const measured = JSON.stringify({
          collapsed,
          scrolling,
          scrollbarWidth,
        });
        if (scrollbarWidth > 0) {
          expect(
            Math.abs(scrolling.answerBody - collapsed.answerBody),
            `滚动条出现后回答正文宽度变了 ${measured}`,
          ).to.be.at.most(0.5);
          expect(
            Math.abs(scrolling.question - collapsed.question),
            `滚动条出现后提问块宽度变了 ${measured}`,
          ).to.be.at.most(0.5);
        } else {
          // headless Gecko 的滚动条不占宽度，量不到几何差，只锁槽位声明（见 docs/agents/testing.md「已知空白」）。
          expect(
            win.getComputedStyle(probe.thread).scrollbarGutter,
            `对话区没有预留滚动条槽位 ${measured}`,
          ).to.equal("stable");
        }
      } finally {
        control.remove();
        probe.remove();
      }
    });

    for (const width of WIDTHS) {
      it(`${width}px 下思考过程与回答都不横向溢出`, function () {
        const probe = mountProbe(win, width);
        try {
          probe.render(jitterState(1, OVERLONG_REASONING));
          expectProbeEnvironment(win.document, width, probe.host, probe.thread);

          const body = expandReasoning(probe.thread);
          const measured = JSON.stringify({
            width,
            threadScrollWidth: probe.thread.scrollWidth,
            threadClientWidth: probe.thread.clientWidth,
            bodyScrollWidth: body.scrollWidth,
            bodyClientWidth: body.clientWidth,
            bodyRight: Math.round(rectOf(body).right),
            threadRight: Math.round(rectOf(probe.thread).right),
            hostScrollWidth: probe.host.scrollWidth,
            hostClientWidth: probe.host.clientWidth,
          });

          expect(
            probe.thread.scrollWidth,
            `对话区横向溢出 ${measured}`,
          ).to.equal(probe.thread.clientWidth);
          expect(
            body.scrollWidth,
            `思考过程正文横向溢出 ${measured}`,
          ).to.be.at.most(body.clientWidth);
          expect(
            probe.host.scrollWidth,
            `侧边栏横向溢出 ${measured}`,
          ).to.be.at.most(probe.host.clientWidth);
          expectInsideThread(body, probe.thread, measured);
        } finally {
          probe.remove();
        }
      });
    }
  });
});
