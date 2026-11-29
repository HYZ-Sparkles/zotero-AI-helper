import { createIcon } from "./icons";
import { pageLabelText } from "../context/materials";
import { createHtmlSanitizer, renderAnswerHtml } from "./markdown";
import type { PanelState, SelectionChip, TurnView } from "./state";

export const FOLLOW_THRESHOLD_PX = 48;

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
 * 面板所在的 Zotero 主窗口是 XHTML 文档，HTML 片段的空元素标签在这里不是良构
 * XML，因此先在临时 HTML 文档里解析、再把节点导入面板文档。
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
  const pages = pageLabelText(selection.pageLabels);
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
  return block;
}

function renderAnswer(
  doc: Document,
  turn: Extract<TurnView, { kind: "answer" }>,
  sanitize: ReturnType<typeof createHtmlSanitizer>,
  streaming: boolean,
): Element {
  const block = doc.createElement("div");
  block.className = "zah-answer";
  block.dataset.turnId = turn.id;
  if (turn.reasoning) {
    const reasoning = doc.createElement("div");
    reasoning.className = "zah-reasoning";
    if (turn.reasoning.state === "streaming") {
      reasoning.classList.add("zah-reasoning-live");
    }
    const label = doc.createElement("div");
    label.className = "zah-reasoning-label";
    label.textContent =
      turn.reasoning.state === "streaming" ? "思考中…" : "思考过程";
    const body = doc.createElement("div");
    body.className = "zah-reasoning-body";
    body.textContent = turn.reasoning.text;
    reasoning.append(label, body);
    block.append(reasoning);
  }
  if (turn.status === "error") {
    const row = doc.createElement("div");
    row.className = "zah-error";
    row.textContent = `回答失败：${turn.errorText ?? "请求失败"}`;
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
    "划选文字后点「问 AI」可附带选中段落；打开「携带全文」可问全文";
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
 * 线程渲染 = f(state)。跟随状态只由用户滚动改写：滚轮 / 拖滚动条 / 触控之后
 * 的滚动事件才算用户操作，程序渲染与「回到最新」的平滑回底都不改动它。
 */
export function createThread(root: HTMLElement): (state: PanelState) => void {
  const doc = root.ownerDocument as Document;
  const sanitize = createHtmlSanitizer(doc.defaultView as Window);

  let following = true;
  let lastConversationId = "";
  let lastTurnCount = -1;
  let userScrolling = false;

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
    button.addEventListener("click", () => {
      following = true;
      userScrolling = false;
      showBackToLatest(false);
      root.scrollTo({ top: root.scrollHeight, behavior: "smooth" });
    });
    wrap.append(button);
    backToLatest = button;
  }

  root.addEventListener("scroll", () => {
    if (!userScrolling) {
      return;
    }
    const affordance = scrollAffordance(distanceToBottom(root));
    following = affordance.following;
    showBackToLatest(affordance.showBackToLatest);
  });

  root.addEventListener("click", (event) => openExternalLink(doc, event));

  return (state: PanelState) => {
    if (
      state.conversation.id !== lastConversationId ||
      state.turns.length !== lastTurnCount
    ) {
      following = true;
    }
    lastConversationId = state.conversation.id;
    lastTurnCount = state.turns.length;

    root.replaceChildren();
    if (!state.turns.length) {
      root.append(renderEmpty(doc));
    } else {
      const lastIndex = state.turns.length - 1;
      state.turns.forEach((turn, index) => {
        root.append(
          turn.kind === "question"
            ? renderQuestion(doc, turn)
            : renderAnswer(
                doc,
                turn,
                sanitize,
                state.composer.streaming && index === lastIndex,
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
}
