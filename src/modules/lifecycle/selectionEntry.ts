import {
  annotationPageNumbers,
  createSelectionMaterial,
  pageLabelText,
  type SelectionAnnotation,
} from "../materials/materials";
import { pdfDocumentOfReader } from "../materials/fullTextCache";
import { getPageText } from "../materials/pageText";
import type { Selection } from "../draft/draft";
import { sidebarFor } from "../ui/sidebar";
import { sectionHost, sectionPaneKey } from "./readerSection";

const TRIGGER_LABEL = "问 AI";
const FOCUS_RETRY_MS = 50;
const FOCUS_RETRY_LIMIT = 40;
/** 对齐窗口的帧数上限：约 0.75 秒，够 Zotero 把异步渲染的行落定。 */
const ALIGN_FRAME_BUDGET = 45;
/** 连续多少帧布局指纹不变算「落定」。 */
const ALIGN_STABLE_FRAMES = 2;
/** 用户自己动了条目面板的手势：窗口期内出现就取消对齐，不把视图拽回去。 */
const USER_SCROLL_EVENTS = [
  "wheel",
  "pointerdown",
  "keydown",
  "touchstart",
] as const;

type ReaderInstance = _ZoteroTypes.ReaderInstance;
type MainWindow = _ZoteroTypes.MainWindow;

/** Zotero 的 sidenav 按钮只需读到 data-pane 并能派发点击。 */
interface SidenavButton {
  getAttribute(name: string): string | null;
  dispatchEvent(event: Event): boolean;
}

/** 只主窗口的阅读器有可展开的上下文面板，独立阅读器窗口不提供入口。 */
function readerTabWindow(reader: ReaderInstance): MainWindow | null {
  const win = Zotero.getMainWindow();
  if (!win || win.Zotero_Tabs.selectedType !== "reader") {
    return null;
  }
  return win.Zotero.Reader.getByTabID(win.Zotero_Tabs.selectedID) === reader
    ? win
    : null;
}

function itemDetails(win: MainWindow): HTMLElement | null {
  return win.document.getElementById(
    `${win.Zotero_Tabs.selectedID}-context`,
  ) as HTMLElement | null;
}

function sectionBody(win: MainWindow): HTMLElement | null {
  return (
    sectionHost(itemDetails(win))?.querySelector<HTMLElement>(
      '[data-type="body"]',
    ) ?? null
  );
}

function expandContextPane(win: MainWindow): void {
  const pane = win.ZoteroContextPane;
  if (pane?.collapsed) {
    pane.togglePane();
  }
}

/**
 * 展开走 Zotero `.head` 上的折叠监听，插件不写 `open`、不存状态，见
 * docs/agents/zotero-host-constraints.md「折叠交还 Zotero」；已展开时不动它，否则每点一次
 * 「问 AI」都会把 max-height 过渡再跑一遍。
 */
function expandSection(win: MainWindow): void {
  const collapsible = sectionHost(itemDetails(win))?.querySelector(
    "collapsible-section",
  );
  if (!collapsible || collapsible.hasAttribute("open")) {
    return;
  }
  collapsible
    .querySelector(".head")
    ?.dispatchEvent(new win.MouseEvent("click", { bubbles: true, detail: 1 }));
}

/** 一帧的布局指纹：section 的上下边与滚动容器的滚动状态，用来判断条目面板是否还在重排。 */
function layoutSignature(section: HTMLElement, pane: HTMLElement): string {
  const rect = section.getBoundingClientRect();
  return [rect.top, rect.bottom, pane.scrollTop, pane.scrollHeight]
    .map((value) => Math.round(value))
    .join(",");
}

function sectionFullyVisible(section: HTMLElement, pane: HTMLElement): boolean {
  const rect = section.getBoundingClientRect();
  const paneRect = pane.getBoundingClientRect();
  return rect.top >= paneRect.top - 1 && rect.bottom <= paneRect.bottom + 1;
}

/**
 * Zotero 的 `scrollToPane` 按重排前的布局落位，section 会差出十几 px，见
 * docs/agents/zotero-host-constraints.md「上下文面板展开后条目面板还会重排」：等布局稳定后
 * 补一次对齐，已经在可视区里就不动，且只盯点击后的一小段时间；用户自己滚了就取消。
 */
function keepSectionAligned(win: MainWindow): void {
  const anchor = sectionHost(itemDetails(win));
  const pane = anchor?.closest("#zotero-view-item") as HTMLElement | null;
  if (!pane) {
    return;
  }
  let remaining = ALIGN_FRAME_BUDGET;
  let frame = 0;
  let signature = "";
  let stableFrames = 0;
  const stop = (): void => {
    win.cancelAnimationFrame(frame);
    for (const type of USER_SCROLL_EVENTS) {
      pane.removeEventListener(type, stop);
    }
  };
  const tick = (): void => {
    remaining -= 1;
    // 展开上下文面板会重渲染 section，每帧重新取。
    const section = sectionHost(itemDetails(win));
    const view = section?.closest("#zotero-view-item") as HTMLElement | null;
    if (!section || !view) {
      stop();
      return;
    }
    const current = layoutSignature(section, view);
    stableFrames = current === signature ? stableFrames + 1 : 0;
    signature = current;
    if (
      stableFrames >= ALIGN_STABLE_FRAMES &&
      !sectionFullyVisible(section, view)
    ) {
      section.scrollIntoView({ block: "start" });
      stableFrames = 0;
      signature = layoutSignature(section, view);
    }
    if (remaining <= 0) {
      stop();
      return;
    }
    frame = win.requestAnimationFrame(tick);
  };
  for (const type of USER_SCROLL_EVENTS) {
    pane.addEventListener(type, stop, { passive: true, once: true });
  }
  frame = win.requestAnimationFrame(tick);
}

/** 走 Zotero 的 sidenav 自己的点击处理，激活 AI Helper section。 */
function activateSection(win: MainWindow): void {
  const key = sectionPaneKey();
  if (!key) {
    return;
  }
  const sidenav = win.ZoteroContextPane?.sidenav;
  const buttons = sidenav?.querySelectorAll(".btn") as unknown as
    ArrayLike<SidenavButton> | undefined;
  const button = buttons
    ? Array.from(buttons).find(
        (element) => element.getAttribute("data-pane") === key,
      )
    : undefined;
  if (!button) {
    return;
  }
  button.dispatchEvent(
    new win.MouseEvent("click", { bubbles: true, detail: 1 }),
  );
}

function focusComposer(win: MainWindow, attempts = FOCUS_RETRY_LIMIT): void {
  const textarea = sectionBody(win)?.querySelector<HTMLElement>(
    '[data-zah="composer"] textarea',
  );
  if (textarea) {
    textarea.focus();
    return;
  }
  if (attempts <= 0) {
    return;
  }
  win.setTimeout(() => focusComposer(win, attempts - 1), FOCUS_RETRY_MS);
}

async function selectionMaterial(
  reader: ReaderInstance,
  annotation: SelectionAnnotation,
): Promise<Selection | null> {
  const pageNumbers = annotationPageNumbers(annotation);
  const pageTexts = await getPageText(pdfDocumentOfReader(reader), pageNumbers);
  return createSelectionMaterial(annotation.text ?? "", pageNumbers, pageTexts);
}

/** 侧边栏要挂载完才有输入草稿可写，因此与聚焦输入框一样按固定间隔重试，超时放弃。 */
function applyDraftSelection(
  win: MainWindow,
  selection: Selection,
  attempts = FOCUS_RETRY_LIMIT,
): void {
  const body = sectionBody(win);
  const sidebar = body ? sidebarFor(body) : null;
  if (sidebar) {
    sidebar.setDraftSelection(selection);
    return;
  }
  if (attempts <= 0) {
    return;
  }
  win.setTimeout(
    () => applyDraftSelection(win, selection, attempts - 1),
    FOCUS_RETRY_MS,
  );
}

async function openFromSelection(
  win: MainWindow,
  reader: ReaderInstance,
  annotation: SelectionAnnotation,
): Promise<void> {
  const selection = await selectionMaterial(reader, annotation);
  if (!selection) {
    return;
  }
  expandContextPane(win);
  // 折叠的 section 只有 header 高，先展开再交给 sidenav 滚：Zotero 的 `scrollToPane` 把它滚到
  // 条目面板可视区顶部，并按 `--min-scroll-height` 补足下方空间。
  expandSection(win);
  activateSection(win);
  keepSectionAligned(win);
  applyDraftSelection(win, selection);
  focusComposer(win);
}

function createTrigger(
  doc: Document,
  onActivate: () => void,
  materialLabel: string,
): Element {
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "toolbar-button wide-button";
  button.title = materialLabel
    ? `携带${materialLabel}提问`
    : "携带选中文字提问";
  button.textContent = TRIGGER_LABEL;
  button.addEventListener("click", onActivate);
  return button;
}

function handleSelectionEntry(event: {
  reader: ReaderInstance;
  doc: Document;
  params: { annotation?: SelectionAnnotation };
  append: (...nodes: Array<Node | string>) => void;
}): void {
  const annotation = event.params.annotation;
  const win = readerTabWindow(event.reader);
  if (!annotation || !win || event.reader.type !== "pdf") {
    return;
  }
  const pages = pageLabelText(annotationPageNumbers(annotation));
  event.append(
    createTrigger(
      event.doc,
      () => {
        void openFromSelection(win, event.reader, annotation);
      },
      pages,
    ),
  );
}

function register(): void {
  Zotero.Reader.registerEventListener(
    "renderTextSelectionPopup",
    handleSelectionEntry,
    addon.data.config.addonID,
  );
}

function unregister(): void {
  Zotero.Reader.unregisterEventListener(
    "renderTextSelectionPopup",
    handleSelectionEntry,
  );
}

const selectionEntry = { id: "selectionEntry", register, unregister };

export default selectionEntry;
