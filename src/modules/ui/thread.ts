import { createIcon } from "./icons";
import { pageLabelText } from "../materials/materials";
import { createImageChips } from "./imageChips";
import { createHtmlSanitizer, renderAnswerHtml } from "./markdown";
import { threadStructure } from "./threadStructure";
import type {
  FullTextView,
  SidebarState,
  ReasoningView,
  SelectionChip,
  TurnView,
} from "./state";

export const FOLLOW_THRESHOLD_PX = 48;

export const PARAMETER_HINT =
  "该模型可能不接受 temperature，可在模型详情里关闭";

/** 归一化摘要无法可靠区分参数类错误，没说完的一轮统一补参数与重试两条提示。 */
export function answerErrorHints(): string[] {
  return ["输入 /retry 可撤回这一轮重发", PARAMETER_HINT];
}

export interface ScrollAffordance {
  following: boolean;
  showBackToLatest: boolean;
}

/**
 * 距底距离算不算「在底部」：与 `followAfterUserScroll` 用同一个阈值。
 * 用户滚动的方向判定在 `followAfterUserScroll` 里，这里只回答距离问题。
 */
export function scrollAffordance(distancePx: number): ScrollAffordance {
  const following = distancePx < FOLLOW_THRESHOLD_PX;
  return { following, showBackToLatest: !following };
}

export type FollowDecision = "follow" | "stop" | "keep";

/**
 * 用户滚动之后该不该跟随：往上滚（scrollTop 变小）立刻停止，不看幅度；
 * 滚回距底不超过阈值时恢复；其余保持原状态。
 * 没有位移的 scroll 事件（平台给程序化滚动补发的重复事件）不改状态，
 * 否则刚停下的小幅上翻会被下一个空事件按距离重新判成「还在底部」。
 */
export function followAfterUserScroll(
  previousTop: number,
  currentTop: number,
  distancePx: number,
): FollowDecision {
  if (currentTop < previousTop) {
    return "stop";
  }
  if (currentTop === previousTop) {
    return "keep";
  }
  return distancePx <= FOLLOW_THRESHOLD_PX ? "follow" : "keep";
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

const TEXT_NODE = 3;

function textNodesOf(root: Node, found: Node[] = []): Node[] {
  for (let node = root.firstChild; node; node = node.nextSibling) {
    if (node.nodeType === TEXT_NODE) {
      found.push(node);
    } else {
      textNodesOf(node, found);
    }
  }
  return found;
}

/** 选中文字的端点相对容器开头的字符偏移；端点不在容器内时返回 null。 */
function offsetWithin(
  doc: Document,
  container: Node,
  node: Node,
  offset: number,
): number | null {
  if (node !== container && !container.contains(node)) {
    return null;
  }
  const range = doc.createRange();
  range.selectNodeContents(container);
  range.setEnd(node, offset);
  return range.toString().length;
}

interface TextPoint {
  node: Node;
  offset: number;
}

function pointAt(container: Node, offset: number): TextPoint | null {
  let remaining = offset;
  for (const node of textNodesOf(container)) {
    const length = node.textContent?.length ?? 0;
    if (remaining <= length) {
      return { node, offset: remaining };
    }
    remaining -= length;
  }
  return null;
}

interface SelectionOffsets {
  anchor: number;
  focus: number;
}

interface SavedSelection extends SelectionOffsets {
  text: string;
}

/** 正文重写会摧毁容器里的节点：记下选中的子串与端点偏移，重写后按子串就近找回。 */
function saveSelection(doc: Document, container: Node): SavedSelection | null {
  const selection = doc.getSelection();
  if (!selection?.anchorNode || !selection.focusNode) {
    return null;
  }
  const anchor = offsetWithin(
    doc,
    container,
    selection.anchorNode,
    selection.anchorOffset,
  );
  const focus = offsetWithin(
    doc,
    container,
    selection.focusNode,
    selection.focusOffset,
  );
  if (anchor === null || focus === null) {
    return null;
  }
  return { anchor, focus, text: selection.toString() };
}

/** 从 `around` 出发找最近的同文本区间：正文只追加，最近那一处就是原来选中的。 */
function nearestOccurrence(
  text: string,
  needle: string,
  around: number,
): number | null {
  let best: number | null = null;
  for (
    let at = text.indexOf(needle);
    at !== -1;
    at = text.indexOf(needle, at + 1)
  ) {
    if (best === null || Math.abs(at - around) < Math.abs(best - around)) {
      best = at;
    }
  }
  return best;
}

/** 标记被后续片段闭合时渲染文本会变短，偏移随之漂移，所以先按子串定位再退回偏移。 */
function selectionOffsets(
  container: Node,
  saved: SavedSelection,
): SelectionOffsets {
  const found = saved.text
    ? nearestOccurrence(
        container.textContent ?? "",
        saved.text,
        Math.min(saved.anchor, saved.focus),
      )
    : null;
  if (found === null) {
    return { anchor: saved.anchor, focus: saved.focus };
  }
  return saved.anchor <= saved.focus
    ? { anchor: found, focus: found + saved.text.length }
    : { anchor: found + saved.text.length, focus: found };
}

function restoreSelection(
  doc: Document,
  container: Node,
  saved: SavedSelection | null,
): void {
  if (!saved) {
    return;
  }
  const selection = doc.getSelection();
  const offsets = selectionOffsets(container, saved);
  const anchor = pointAt(container, offsets.anchor);
  const focus = pointAt(container, offsets.focus);
  if (!selection || !anchor || !focus) {
    return;
  }
  selection.setBaseAndExtent(
    anchor.node,
    anchor.offset,
    focus.node,
    focus.offset,
  );
}

/**
 * 思考过程正文的离开状态按轮次记账：往上滚即离开，滚回距底不到阈值才恢复；
 * 程序化的贴底滚动是往下走，不会被当成离开。按轮次而不是按元素记，
 * 全量重建换掉节点后仍记得用户正读在哪。
 */
interface ReasoningFollow {
  leftBottom(turnId: string): boolean;
  /** 写离开状态；状态真的变化时才通知对话区。 */
  setLeftBottom(turnId: string, left: boolean): void;
}

/**
 * 每个思考过程正文框上一次已知的 scrollTop。程序化贴底是同步改的位置，它补发的 scroll
 * 事件要到下一帧才到，方向判定的基线只能在这里跟着贴底一起写，否则用户上翻会被
 * 当成「没位移」。
 */
const reasoningScrollTops = new WeakMap<HTMLElement, number>();

/** 流式中贴底跟最新推理；用户上翻过的那个正文框保持原位。 */
function followReasoning(
  body: HTMLElement,
  turnId: string,
  reasoningFollow: ReasoningFollow,
): void {
  if (!reasoningFollow.leftBottom(turnId)) {
    body.scrollTop = body.scrollHeight;
  }
  reasoningScrollTops.set(body, body.scrollTop);
}

/** 流式轮的思考过程正文与它的轮次 id：贴底与清状态都按轮次记账。 */
function liveReasoningOf(
  root: HTMLElement,
): { turnId: string; body: HTMLElement } | null {
  const body = root.querySelector<HTMLElement>(
    ".zah-reasoning-live .zah-reasoning-body",
  );
  const answer = body?.closest(".zah-answer") as HTMLElement | null;
  const turnId = answer?.dataset.turnId;
  return body && turnId ? { turnId, body } : null;
}

/** 重建前后的滚动锚点：末轮正文在视口里时按它的屏幕位置，否则退回数值 scrollTop。 */
interface ScrollAnchor {
  scrollTop: number;
  body: { selector: string; top: number } | null;
}

/** 收尾重建里唯一改高度的是思考过程条按既有规则收起，而正文是用户流式中在读的内容。 */
function captureAnchor(root: HTMLElement): ScrollAnchor {
  const scrollTop = root.scrollTop;
  const answer = root.lastElementChild as HTMLElement | null;
  const body = answer?.querySelector<HTMLElement>(".zah-answer-body");
  const bodyRect = body?.getBoundingClientRect();
  const threadRect = root.getBoundingClientRect();
  const visible =
    !!bodyRect &&
    bodyRect.bottom > threadRect.top &&
    bodyRect.top < threadRect.bottom;
  if (!answer || !bodyRect || !visible) {
    return { scrollTop, body: null };
  }
  return {
    scrollTop,
    body: {
      selector: `.zah-answer[data-turn-id="${answer.dataset.turnId}"] .zah-answer-body`,
      top: bodyRect.top,
    },
  };
}

function restoreAnchor(root: HTMLElement, anchor: ScrollAnchor): void {
  const node = anchor.body
    ? root.querySelector<HTMLElement>(anchor.body.selector)
    : null;
  if (!anchor.body || !node) {
    root.scrollTop = anchor.scrollTop;
    return;
  }
  root.scrollTop += node.getBoundingClientRect().top - anchor.body.top;
}

/** 结构未变时只重写末轮正文与思考过程正文：容器节点不换，滚动位置与展开态才保住。 */
function updateLastAnswer(
  doc: Document,
  root: HTMLElement,
  turn: Extract<TurnView, { kind: "answer" }>,
  sanitize: ReturnType<typeof createHtmlSanitizer>,
  reasoningFollow: ReasoningFollow,
): void {
  const answer = root.lastElementChild;
  if (!answer?.classList.contains("zah-answer")) {
    return;
  }
  const reasoning = answer.querySelector<HTMLElement>(".zah-reasoning-body");
  if (reasoning && turn.reasoning) {
    reasoning.textContent = turn.reasoning.text;
    followReasoning(reasoning, turn.id, reasoningFollow);
  }
  const body = answer.querySelector(".zah-answer-body");
  if (!body) {
    return;
  }
  const caret = body.querySelector(".zah-stream-caret");
  const saved = saveSelection(doc, body);
  replaceWithHtml(doc, body, renderAnswerHtml(turn.content, sanitize));
  if (caret) {
    body.append(caret);
  }
  restoreSelection(doc, body, saved);
}

/** 回答块顶部的一条折叠条：折叠态只有一行标签，展开后才显示正文。 */
interface MaterialBar {
  material: "fulltext" | "selection";
  label: string;
  text: string;
}

function renderMaterialBar(doc: Document, bar: MaterialBar): Element {
  const block = doc.createElement("div");
  block.className = "zah-materials";
  block.dataset.material = bar.material;
  const toggle = doc.createElement("button");
  toggle.type = "button";
  toggle.className = "zah-materials-toggle";
  toggle.setAttribute("aria-expanded", "false");
  const label = doc.createElement("span");
  label.className = "zah-materials-label";
  label.textContent = bar.label;
  toggle.append(createIcon(doc, "chevron-down"), label);
  const text = doc.createElement("div");
  text.className = "zah-materials-text";
  text.textContent = bar.text;
  text.hidden = true;
  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") === "true";
    toggle.setAttribute("aria-expanded", String(!open));
    text.hidden = open;
  });
  block.append(toggle, text);
  return block;
}

/** 选中文字条：展开后才显示选中原文。 */
function renderSelectionMaterial(
  doc: Document,
  selection: SelectionChip,
): Element {
  const pages = pageLabelText(selection.pageNumbers);
  return renderMaterialBar(doc, {
    material: "selection",
    label: pages ? `选中文字 · ${pages}` : "选中文字",
    text: selection.text,
  });
}

/** 本轮携带全文条：展开后显示该轮注入 system 的全文原文。 */
function renderFullTextMaterial(
  doc: Document,
  fullText: FullTextView,
): Element {
  return renderMaterialBar(doc, {
    material: "fulltext",
    label: "本轮携带全文",
    text: fullText.text,
  });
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
  if (turn.images.length) {
    const images = doc.createElement("div");
    images.className = "zah-question-images";
    block.append(images);
    createImageChips(images, {
      thumbnail: (hash) =>
        options.imageThumbnail?.(hash) ?? Promise.resolve(null),
    })(turn.images);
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
  reasoningFollow: ReasoningFollow,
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
  if (view.state === "streaming") {
    body.addEventListener("scroll", () => {
      const decision = followAfterUserScroll(
        reasoningScrollTops.get(body) ?? body.scrollTop,
        body.scrollTop,
        distanceToBottom(body),
      );
      reasoningScrollTops.set(body, body.scrollTop);
      if (decision === "keep") {
        return;
      }
      reasoningFollow.setLeftBottom(turnId, decision === "stop");
    });
  }

  const apply = (expanded: boolean) => {
    label.setAttribute("aria-expanded", String(expanded));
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

function renderStoppedFooter(doc: Document, errorText: string | null): Element {
  const footer = doc.createElement("div");
  footer.className = "zah-stopped";
  const summary = doc.createElement("div");
  summary.textContent = errorText ? `回答未完成：${errorText}` : "已停止";
  footer.append(summary);
  if (errorText) {
    for (const text of answerErrorHints()) {
      const hint = doc.createElement("div");
      hint.textContent = text;
      footer.append(hint);
    }
  }
  return footer;
}

function renderAnswer(
  doc: Document,
  turn: Extract<TurnView, { kind: "answer" }>,
  sanitize: ReturnType<typeof createHtmlSanitizer>,
  streaming: boolean,
  showReasoning: boolean,
  reasoningOverrides: ReasoningOverrides,
  reasoningFollow: ReasoningFollow,
): Element {
  const block = doc.createElement("div");
  block.className = "zah-answer";
  block.dataset.turnId = turn.id;
  if (turn.fullText) {
    block.append(renderFullTextMaterial(doc, turn.fullText));
  }
  if (turn.selection) {
    block.append(renderSelectionMaterial(doc, turn.selection));
  }
  if (turn.reasoning && showReasoning) {
    block.append(
      renderReasoning(
        doc,
        turn.id,
        turn.reasoning,
        reasoningOverrides,
        reasoningFollow,
      ),
    );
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
    block.append(renderStoppedFooter(doc, turn.errorText));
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
 * 的滚动事件才算用户操作，往上滚立刻停跟，滚回距底不到阈值才恢复；
 * 程序渲染与「回到最新」的平滑回底都不改动它。
 */
export interface ThreadOptions {
  /** 先前的提问的图片缩略图（data URL）；不传时只显示占位方块。 */
  imageThumbnail?(hash: string): Promise<string | null>;
  /** 「回到最新」按钮挂到哪个定位祖先上：该元素必须自带 `position: relative`。 */
  backToLatestAnchor: HTMLElement;
}

export type ThreadRenderer = ((state: SidebarState) => void) & {
  dispose: () => void;
};

export function createThread(
  root: HTMLElement,
  options: ThreadOptions,
): ThreadRenderer {
  const doc = root.ownerDocument as Document;
  const sanitize = createHtmlSanitizer(doc.defaultView as Window);

  let following = true;
  let lastConversationId = "";
  let lastTurnCount = -1;
  let lastStructure = "";
  let userScrolling = false;
  let lastScrollTop = root.scrollTop;

  const manualReasoning = new Map<string, boolean>();
  const reasoningLeftBottom = new Map<string, boolean>();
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

  const anchor = options.backToLatestAnchor;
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
    const live = liveReasoningOf(root);
    if (live) {
      reasoningLeftBottom.delete(live.turnId);
      live.body.scrollTop = live.body.scrollHeight;
      reasoningScrollTops.set(live.body, live.body.scrollTop);
    }
    root.scrollTo({ top: root.scrollHeight, behavior: "smooth" });
  };
  anchor.querySelector(".zah-back-to-latest")?.remove();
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
  anchor.append(button);
  backToLatest = button;

  /**
   * 用户在思考过程正文里上翻时对话区跟着停跟：正式回答每片段都吸底会把用户
   * 正在读的思考过程推走。只在状态真的变化时动作，避开程序化贴底引起的循环。
   */
  const reasoningFollow: ReasoningFollow = {
    leftBottom: (turnId) => reasoningLeftBottom.get(turnId) === true,
    setLeftBottom: (turnId, left) => {
      if ((reasoningLeftBottom.get(turnId) === true) === left) {
        return;
      }
      reasoningLeftBottom.set(turnId, left);
      following = !left;
      userScrolling = false;
      if (left) {
        showBackToLatest(true);
        return;
      }
      root.scrollTop = root.scrollHeight;
      lastScrollTop = root.scrollTop;
      showBackToLatest(false);
    },
  };

  const onScroll = () => {
    const previousTop = lastScrollTop;
    lastScrollTop = root.scrollTop;
    if (!userScrolling) {
      return;
    }
    const decision = followAfterUserScroll(
      previousTop,
      lastScrollTop,
      distanceToBottom(root),
    );
    if (decision === "keep") {
      return;
    }
    following = decision === "follow";
    showBackToLatest(!following);
  };
  const onClick = (event: MouseEvent) => openExternalLink(doc, event);
  root.addEventListener("scroll", onScroll);
  root.addEventListener("click", onClick);

  const render = (state: SidebarState) => {
    const structure = threadStructure(state);
    const restructured = structure !== lastStructure;
    if (
      state.conversation.id !== lastConversationId ||
      state.turns.length !== lastTurnCount
    ) {
      following = true;
    }
    if (state.conversation.id !== lastConversationId) {
      manualReasoning.clear();
      reasoningLeftBottom.clear();
    }
    lastConversationId = state.conversation.id;
    lastTurnCount = state.turns.length;
    lastStructure = structure;

    const last = state.turns[state.turns.length - 1];
    if (!restructured) {
      if (last?.kind === "answer") {
        updateLastAnswer(doc, root, last, sanitize, reasoningFollow);
      }
    } else {
      const anchor = following ? null : captureAnchor(root);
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
                  reasoningFollow,
                ),
          );
        });
        // 思考过程正文插入文档后才有布局，首帧的贴底只能放在这里。
        const live = liveReasoningOf(root);
        if (live) {
          followReasoning(live.body, live.turnId, reasoningFollow);
        }
      }
      if (anchor) {
        restoreAnchor(root, anchor);
      }
    }

    if (following) {
      userScrolling = false;
      root.scrollTop = root.scrollHeight;
    }
    showBackToLatest(!following);
    lastScrollTop = root.scrollTop;
  };

  const dispose = () => {
    root.removeEventListener("wheel", markGesture);
    root.removeEventListener("touchmove", markGesture);
    root.removeEventListener("pointerdown", markGesture);
    root.removeEventListener("scroll", onScroll);
    root.removeEventListener("click", onClick);
    backToLatest?.remove();
  };

  return Object.assign(render, { dispose });
}
