import { createIcon } from "./icons";
import { pageLabelText } from "../materials/materials";
import { createImageChips } from "./imageChips";
import { createHtmlSanitizer, renderAnswerHtml } from "./markdown";
import type {
  SidebarState,
  ReasoningView,
  SelectionChip,
  TurnView,
} from "./state";

export const FOLLOW_THRESHOLD_PX = 48;

export const PARAMETER_HINT =
  "该模型可能不接受 temperature，可在模型详情里关闭";

/** 归一化摘要无法可靠区分参数类错误，统一在出错行补参数与重试两条提示。 */
export function answerErrorHints(): string[] {
  return ["输入 /retry 可撤回这一轮重发", PARAMETER_HINT];
}

export interface ScrollAffordance {
  following: boolean;
  showBackToLatest: boolean;
}

/**
 * 距底距离决定是否继续跟随底部和是否显示「回到最新」。
 * 只有用户主动滚动才用本函数改写跟随状态，程序渲染与平滑回底不调用。
 */
export function scrollAffordance(distancePx: number): ScrollAffordance {
  const following = distancePx < FOLLOW_THRESHOLD_PX;
  return { following, showBackToLatest: !following };
}

interface HtmlParserWindow {
  DOMParser: new () => {
    parseFromString(html: string, type: string): Document;
  };
}

function distanceToBottom(element: HTMLElement): number {
  return element.scrollHeight - element.scrollTop - element.clientHeight;
}

/**
 * 侧边栏所在的 Zotero 主窗口是 XHTML 文档，HTML 片段的空元素标签在这里不是良构
 * XML，因此先在临时 HTML 文档里解析、再把节点导入侧边栏文档。
 */
function replaceWithHtml(doc: Document, target: Element, html: string): void {
  const view = doc.defaultView as unknown as HtmlParserWindow | null;
  if (!view?.DOMParser) {
    target.textContent = html;
    return;
  }
  const source = new view.DOMParser().parseFromString(html, "text/html");
  const body = source.body as HTMLElement | null;
  if (!body) {
    target.textContent = html;
    return;
  }
  const fragment = doc.createDocumentFragment();
  for (let index = 0; index < body.childNodes.length; index += 1) {
    const node = body.childNodes[index];
    if (node) {
      fragment.append(doc.importNode(node, true));
    }
  }
  target.replaceChildren(fragment);
}

/** 材料条：提问固定携带的选中文字可在这里核对，展开后才显示原文。 */
function renderSelectionMaterial(
  doc: Document,
  selection: SelectionChip,
): Element {
  const block = doc.createElement("div");
  block.className = "zah-materials";
  const toggle = doc.createElement("button");
  toggle.type = "button";
  toggle.className = "zah-materials-toggle";
  toggle.setAttribute("aria-expanded", "false");
  const label = doc.createElement("span");
  label.className = "zah-materials-label";
  const pages = pageLabelText(selection.pageNumbers);
  label.textContent = pages ? `选中文字 · ${pages}` : "选中文字";
  toggle.append(createIcon(doc, "chevron-down"), label);
  const text = doc.createElement("div");
  text.className = "zah-materials-text";
  text.textContent = selection.text;
  text.hidden = true;
  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") === "true";
    toggle.setAttribute("aria-expanded", String(!open));
    text.hidden = open;
  });
  block.append(toggle, text);
  return block;
}

function renderQuestion(
  doc: Document,
  turn: Extract<TurnView, { kind: "question" }>,
  options: ThreadOptions,
): Element {
  const block = doc.createElement("div");
  block.className = "zah-question";
  block.dataset.turnId = turn.id;
  const text = doc.createElement("div");
  text.className = "zah-question-text";
  text.textContent = turn.text;
  block.append(text);
  if (turn.selection) {
    block.append(renderSelectionMaterial(doc, turn.selection));
  }
  if (turn.images.length) {
    const images = doc.createElement("div");
    images.className = "zah-question-images";
    block.append(images);
    createImageChips(images, {
      thumbnail: (hash) =>
        options.imageThumbnail?.(hash) ?? Promise.resolve(null),
    })(turn.images);
  }
  if (turn.carryFullText) {
    const carried = doc.createElement("div");
    carried.className = "zah-materials-note";
    carried.textContent = "携带全文";
    block.append(carried);
  }
  return block;
}

interface ReasoningOverrides {
  expanded(turnId: string, state: "streaming" | "done" | "stopped"): boolean;
  set(turnId: string, expanded: boolean): void;
}

/**
 * 思考过程条流式中默认展开、正常完成后自动收起；用户手动点过的展开状态优先。
 * 被停止的一轮保留用户的观看状态（默认仍展开），只有正常完成才自动收起。
 */
function renderReasoning(
  doc: Document,
  turnId: string,
  view: ReasoningView,
  overrides: ReasoningOverrides,
): Element {
  const block = doc.createElement("div");
  block.className = "zah-reasoning";
  if (view.state === "streaming") {
    block.classList.add("zah-reasoning-live");
  }

  const label = doc.createElement("div");
  label.className = "zah-reasoning-label";
  label.setAttribute("role", "button");
  label.tabIndex = 0;
  label.style.display = "flex";
  label.style.alignItems = "center";
  label.style.gap = "var(--zah-sp-1)";
  label.style.cursor = "pointer";
  const chevron = createIcon(doc, "chevron-down");
  const text = doc.createElement("span");
  text.textContent =
    view.state === "streaming"
      ? "思考中…"
      : view.state === "stopped"
        ? "思考过程 · 已停止"
        : "思考过程";
  label.append(chevron, text);

  const body = doc.createElement("div");
  body.className = "zah-reasoning-body";
  body.textContent = view.text;

  const apply = (expanded: boolean) => {
    label.setAttribute("aria-expanded", String(expanded));
    (chevron as unknown as SVGElement).style.transform = expanded
      ? "rotate(180deg)"
      : "";
    body.hidden = !expanded;
  };
  const toggle = () => {
    const next = label.getAttribute("aria-expanded") !== "true";
    overrides.set(turnId, next);
    apply(next);
  };
  label.addEventListener("click", (event) => {
    event.preventDefault();
    toggle();
  });
  label.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key !== "Enter" && event.key !== " ") {
      return;
    }
    event.preventDefault();
    toggle();
  });

  apply(overrides.expanded(turnId, view.state));
  block.append(label, body);
  return block;
}

function renderAnswer(
  doc: Document,
  turn: Extract<TurnView, { kind: "answer" }>,
  sanitize: ReturnType<typeof createHtmlSanitizer>,
  streaming: boolean,
  showReasoning: boolean,
  reasoningOverrides: ReasoningOverrides,
): Element {
  const block = doc.createElement("div");
  block.className = "zah-answer";
  block.dataset.turnId = turn.id;
  if (turn.reasoning && showReasoning) {
    block.append(
      renderReasoning(doc, turn.id, turn.reasoning, reasoningOverrides),
    );
  }
  if (turn.status === "error") {
    const row = doc.createElement("div");
    row.className = "zah-error";
    const summary = doc.createElement("div");
    summary.textContent = `回答失败：${turn.errorText ?? "请求失败"}`;
    const hints = answerErrorHints().map((text) => {
      const hint = doc.createElement("div");
      hint.className = "zah-error-hint";
      hint.textContent = text;
      return hint;
    });
    row.append(summary, ...hints);
    block.append(row);
    return block;
  }
  const body = doc.createElement("div");
  body.className = "zah-answer-body";
  replaceWithHtml(doc, body, renderAnswerHtml(turn.content, sanitize));
  block.append(body);
  if (streaming) {
    const caret = doc.createElement("span");
    caret.className = "zah-stream-caret";
    body.append(caret);
  }
  if (turn.status === "stopped") {
    const stopped = doc.createElement("div");
    stopped.className = "zah-stopped";
    stopped.textContent = "已停止";
    block.append(stopped);
  }
  return block;
}

function renderEmpty(doc: Document): Element {
  const empty = doc.createElement("div");
  empty.className = "zah-empty";
  const title = doc.createElement("div");
  title.className = "zah-empty-title";
  title.textContent = "就这篇文献提问";
  const hint = doc.createElement("div");
  hint.className = "zah-empty-hint";
  hint.textContent =
    "划选文字后点「问 AI」可附带选中文字；打开「携带全文」可问全文";
  empty.append(title, hint);
  return empty;
}

function openExternalLink(doc: Document, event: Event): void {
  const anchor = (event.target as Element | null)?.closest?.("a[href]");
  if (!anchor) {
    return;
  }
  event.preventDefault();
  const href = anchor.getAttribute("href") ?? "";
  if (/^https?:/i.test(href)) {
    Zotero.launchURL(href);
  }
}

/**
 * 对话区渲染 = f(state)。跟随状态只由用户滚动改写：滚轮 / 拖滚动条 / 触控之后
 * 的滚动事件才算用户操作，程序渲染与「回到最新」的平滑回底都不改动它。
 */
export interface ThreadOptions {
  /** 先前的提问的图片缩略图（data URL）；不传时只显示占位方块。 */
  imageThumbnail?(hash: string): Promise<string | null>;
}

export type ThreadRenderer = ((state: SidebarState) => void) & {
  dispose: () => void;
};

export function createThread(
  root: HTMLElement,
  options: ThreadOptions = {},
): ThreadRenderer {
  const doc = root.ownerDocument as Document;
  const sanitize = createHtmlSanitizer(doc.defaultView as Window);

  let following = true;
  let lastConversationId = "";
  let lastTurnCount = -1;
  let lastStreaming = false;
  let userScrolling = false;

  const manualReasoning = new Map<string, boolean>();
  const reasoningOverrides: ReasoningOverrides = {
    expanded(turnId, state) {
      const manual = manualReasoning.get(turnId);
      if (manual !== undefined) {
        return manual;
      }
      return state !== "done";
    },
    set(turnId, expanded) {
      manualReasoning.set(turnId, expanded);
    },
  };

  const markGesture = () => {
    userScrolling = true;
  };
  root.addEventListener("wheel", markGesture, { passive: true });
  root.addEventListener("touchmove", markGesture, { passive: true });
  root.addEventListener("pointerdown", markGesture);

  const wrap = root.parentElement;
  let backToLatest: HTMLElement | null = null;
  const showBackToLatest = (visible: boolean) => {
    if (backToLatest) {
      backToLatest.hidden = !visible;
    }
  };
  const onBackToLatest = () => {
    following = true;
    userScrolling = false;
    showBackToLatest(false);
    root.scrollTo({ top: root.scrollHeight, behavior: "smooth" });
  };
  if (wrap) {
    wrap.querySelector(".zah-back-to-latest")?.remove();
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "zah-back-to-latest";
    button.title = "回到最新";
    button.hidden = true;
    button.append(createIcon(doc, "chevron-down"));
    const label = doc.createElement("span");
    label.textContent = "回到最新";
    button.append(label);
    button.addEventListener("click", onBackToLatest);
    wrap.append(button);
    backToLatest = button;
  }

  const onScroll = () => {
    if (!userScrolling) {
      return;
    }
    const affordance = scrollAffordance(distanceToBottom(root));
    following = affordance.following;
    showBackToLatest(affordance.showBackToLatest);
  };
  const onClick = (event: MouseEvent) => openExternalLink(doc, event);
  root.addEventListener("scroll", onScroll);
  root.addEventListener("click", onClick);

  const render = (state: SidebarState) => {
    if (
      state.conversation.id !== lastConversationId ||
      state.turns.length !== lastTurnCount
    ) {
      following = true;
    }
    if (state.conversation.id !== lastConversationId) {
      manualReasoning.clear();
    }
    if (state.composer.streaming && !lastStreaming) {
      const streaming = state.turns[state.turns.length - 1];
      if (streaming) {
        manualReasoning.delete(streaming.id);
      }
    }
    lastStreaming = state.composer.streaming;
    lastConversationId = state.conversation.id;
    lastTurnCount = state.turns.length;

    root.replaceChildren();
    if (!state.turns.length) {
      root.append(renderEmpty(doc));
    } else {
      const lastIndex = state.turns.length - 1;
      const showReasoning = state.models.current?.showReasoning ?? true;
      state.turns.forEach((turn, index) => {
        root.append(
          turn.kind === "question"
            ? renderQuestion(doc, turn, options)
            : renderAnswer(
                doc,
                turn,
                sanitize,
                state.composer.streaming && index === lastIndex,
                showReasoning,
                reasoningOverrides,
              ),
        );
      });
    }

    if (following) {
      userScrolling = false;
      root.scrollTop = root.scrollHeight;
      showBackToLatest(false);
      return;
    }
    showBackToLatest(scrollAffordance(distanceToBottom(root)).showBackToLatest);
  };

  const dispose = () => {
    root.removeEventListener("wheel", markGesture);
    root.removeEventListener("touchmove", markGesture);
    root.removeEventListener("pointerdown", markGesture);
    root.removeEventListener("scroll", onScroll);
    root.removeEventListener("click", onClick);
    backToLatest?.removeEventListener("click", onBackToLatest);
  };

  return Object.assign(render, { dispose });
}
