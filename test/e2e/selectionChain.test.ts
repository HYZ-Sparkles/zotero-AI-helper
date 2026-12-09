// S2-2.1–2.6 / S2-1.2：划选「问 AI」全链路。真条目 + 真 PDF + `Zotero.Reader.open` 的真阅读器 +
// 插件自己挂的 section；annotation 的页码与矩形取自阅读器当前页的真实文本层，事件按 Zotero 自己的
// `renderTextSelectionPopup` 派发（`append` 与真实弹窗同构），回答由 node 侧假服务按选中文字里的
// 标记句分派。
import type {
  ConversationDocument,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  loadConversationDocument,
} from "../../src/modules/conversation/store";
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
  setDefaultModel,
  upsertModel,
  upsertProfile,
  type ProfilesDocument,
} from "../../src/modules/profiles/schema";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import {
  MARKER_ANSWERS,
  SELECTION_PAGE_TEXT_PRESENT,
  selectionAnswerChunks,
} from "../../scripts/answerServerFixtures.mjs";
import { ANSWER_SERVER_PORT } from "../../scripts/answerServerPort.mjs";
import { box, decodeBase64, waitForPdfJs } from "./fixtures";
import { setContextPaneCollapsed, until } from "./harness";

/**
 * 两页 PDF：第 1 页一行正文；第 2 页两行——第一行是标记句（划选只选它），第二行
 * `SELECTION_PAGE_TEXT_MARKER` 只在页文本里，用来区分「请求带上了所在页的页文本」与「只带了选中文字」。
 */
const TWO_PAGE_PDF_BASE64 =
  "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUiA2IDAgUl0gL0NvdW50IDIgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAzMDAgMjAwXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA1MyA+PgpzdHJlYW0KQlQgL0YxIDE0IFRmIDIwIDE1MCBUZCAoWkFIIHNlbGVjdGlvbiBwYWdlIG9uZSkgVGogRVQKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9UeXBlIC9Gb250IC9TdWJ0eXBlIC9UeXBlMSAvQmFzZUZvbnQgL0hlbHZldGljYSA+PgplbmRvYmoKNiAwIG9iago8PCAvVHlwZSAvUGFnZSAvUGFyZW50IDIgMCBSIC9NZWRpYUJveCBbMCAwIDMwMCAyMDBdIC9Db250ZW50cyA3IDAgUiAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA1IDAgUiA+PiA+PiA+PgplbmRvYmoKNyAwIG9iago8PCAvTGVuZ3RoIDEwOSA+PgpzdHJlYW0KQlQgL0YxIDE0IFRmIDIwIDE1MCBUZCAoWkFIIHNlbGVjdGlvbiBtYXJrZXIgc2VudGVuY2UpIFRqIEVUCkJUIC9GMSAxNCBUZiAyMCAxMTAgVGQgKFpBSCBwYWdlIHR3byB0YWlsKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCnhyZWYKMCA4CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAwOSAwMDAwMCBuIAowMDAwMDAwMDU4IDAwMDAwIG4gCjAwMDAwMDAxMjEgMDAwMDAgbiAKMDAwMDAwMDI0NyAwMDAwMCBuIAowMDAwMDAwMzUwIDAwMDAwIG4gCjAwMDAwMDA0MjAgMDAwMDAgbiAKMDAwMDAwMDU0NiAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDggL1Jvb3QgMSAwIFIgPj4Kc3RhcnR4cmVmCjcwNgolJUVPRgo=";

const FIRST_PAGE_TEXT = "ZAH selection page one";
/** 只写在第二页正文里：提问正文没有它，回答命中它只能是请求带上了选中文字。 */
const SELECTION_TEXT = "ZAH selection marker sentence";
const QUESTION = "这段说的什么？";
const ANSWER_BASE_URL = `http://127.0.0.1:${ANSWER_SERVER_PORT}/selection/v1`;
/** 一屏高度下方留的余量，口径同 `test/e2e/readerPane.test.ts` 与 docs/adr/0004-sidebar-as-scrolling-section.md。 */
const SECTION_BOTTOM_MARGIN_PX = 8;
const HEIGHT_TOLERANCE_PX = 1;

/** 与 `SelectionAnnotation` 同形：页码与矩形都来自阅读器当前页的真实文本层。 */
interface SelectionAnnotation {
  text: string;
  pageLabel: string;
  position: { pageIndex: number; rects: number[][] };
}

/** 失败信息里点名焦点落在哪：DOM 元素直接进断言消息会打不出可读差异。 */
function describeNode(node: Element | null): string {
  if (!node) {
    return "null";
  }
  const className = node.getAttribute("class");
  return className ? `${node.tagName}.${className}` : node.tagName;
}

async function waitForElement<T extends Element>(
  probe: () => T | null | undefined,
  timeout: number,
  label: string,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value) {
      return value;
    }
    if (Date.now() - start > timeout) {
      throw new Error(`等待超时：${label}`);
    }
    await Zotero.Promise.delay(100);
  }
}

describe("S2-2.1–2.6 / 1.2 划选「问 AI」全链路", function () {
  this.timeout(120000);

  let win: any;
  let reader: any = null;
  let parent: any = null;
  let attachment: any = null;
  let filePath = "";
  let originalProfiles: ProfilesDocument;
  let originalLastProfileId: string;
  let popups: HTMLElement[] = [];

  before(async function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    originalProfiles = await readProfiles();
    originalLastProfileId = readLastProfileId();

    const profile = createProfile({
      name: "划选全链路",
      baseURL: ANSWER_BASE_URL,
      keyCipher: "e2e-selection-chain",
    });
    const model = createModel({
      modelName: "e2e-selection",
      displayName: "E2E Selection",
    });
    let document = upsertProfile(emptyProfilesDocument(), profile);
    document = upsertModel(document, profile.id, model);
    document = setDefaultModel(document, profile.id, model.id);
    await writeProfiles(document);
    writeLastProfileId(profile.id);
  });

  after(async function () {
    await writeProfiles(originalProfiles);
    writeLastProfileId(originalLastProfileId);
  });

  afterEach(async function () {
    for (const popup of popups) {
      popup.remove();
    }
    popups = [];
    // 折叠状态存在 Zotero 的 pref（`panes.<pane>.open`）里：用例失败时也要还原成展开，
    // 否则会泄漏到后续文件的阅读器。
    for (const section of Array.from<HTMLElement>(
      win.document.querySelectorAll(
        'item-pane-custom-section[data-pane$="aisidebar"] collapsible-section',
      ),
    )) {
      if (!section.hasAttribute("open")) {
        (section as unknown as { open: boolean }).open = true;
      }
    }
    reader?.close();
    reader = null;
    if (attachment) {
      await IOUtils.remove(conversationFilePath(attachment.key), {
        ignoreAbsent: true,
      });
      await attachment.eraseTx();
    }
    if (parent) {
      await parent.eraseTx();
    }
    attachment = null;
    parent = null;
    if (filePath) {
      await IOUtils.remove(filePath, { ignoreAbsent: true });
      filePath = "";
    }
  });

  async function openReader(): Promise<void> {
    parent = new Zotero.Item("journalArticle");
    parent.libraryID = Zotero.Libraries.userLibraryID;
    parent.setField("title", "划选全链路探针");
    parent.setField("abstractNote", "摘要里没有选中文字的标记句。");
    await parent.saveTx();

    filePath = PathUtils.join(
      (PathUtils as any).tempDir,
      `zah-selection-chain-${Date.now()}.pdf`,
    );
    await IOUtils.write(filePath, decodeBase64(win, TWO_PAGE_PDF_BASE64));
    attachment = await Zotero.Attachments.linkFromFile({
      file: filePath,
      parentItemID: parent.id,
      title: "selection-chain.pdf",
      contentType: "application/pdf",
    });
    reader = await Zotero.Reader.open(attachment.id);
    await reader._initPromise;
  }

  /** 阅读器 app 的窗口（`.selection-popup` 与 `append` 的目标文档都在这里）。 */
  function readerWindow(): any {
    return reader?._iframeWindow ?? null;
  }

  /**
   * 阅读器内层 pdf.js 的 `PDFViewerApplication`。跨 compartment 取到的对象带 Xray 包装：
   * 页码要能写、页对象的方法要能调，都得先拿到裸对象（见 T5 的台账条目）。
   */
  function waive(value: any): any {
    return value?.wrappedJSObject ?? value;
  }

  function pdfViewerApp(): any {
    const view = reader?._internalReader?._primaryView?._iframeWindow;
    return view ? waive(waive(view).PDFViewerApplication) : null;
  }

  /** 阅读器当前显示第几页：读 pdf.js 自己的页码，不是我们写进去的值。 */
  function currentPage(app: any): number {
    return Number(waive(app.pdfViewer)?.currentPageNumber ?? app.page);
  }

  /** 某一页真实文本项的页码与矩形：annotation 只从这里来，不手写坐标。 */
  async function annotationForPage(
    pageNumber: number,
  ): Promise<SelectionAnnotation> {
    const app = pdfViewerApp();
    const page = waive(await app.pdfDocument.getPage(pageNumber));
    const content = await page.getTextContent();
    const items = content.items ?? [];
    let item: any = null;
    for (let index = 0; index < items.length; index += 1) {
      const entry = items[index];
      if (typeof entry?.str === "string" && entry.str.trim()) {
        item = entry;
        break;
      }
    }
    expect(item, `第 ${pageNumber} 页没有可取文本`).to.exist;
    const [, , , , x, y] = item.transform as number[];
    const text = item.str.trim();
    return {
      text,
      pageLabel: String(pageNumber),
      position: {
        pageIndex: pageNumber - 1,
        rects: [[x, y, x + item.width, y + item.height]],
      },
    };
  }

  /**
   * 翻到某一页：pdf.js 刚就绪时第一次设页码会不生效（实测偶发），所以按等待重试。
   */
  async function showPage(pageNumber: number): Promise<void> {
    await until(
      () => {
        const app = pdfViewerApp();
        if (!app) {
          return false;
        }
        if (currentPage(app) === pageNumber) {
          return true;
        }
        app.page = pageNumber;
        return false;
      },
      `阅读器没有翻到第 ${pageNumber} 页`,
      { timeoutMs: 20000, intervalMs: 200 },
    );
  }

  /**
   * 真实弹窗结构：阅读器 app 的 document 里 `.selection-popup > .custom-sections`，
   * `append` 与 reader.js 的 `CustomSections` 一样把节点包进 `.section` 再挂进去。
   */
  function mountSelectionPopup(): {
    customSections: HTMLElement;
  } {
    const doc: Document = readerWindow().document;
    const popup = doc.createElement("div");
    popup.className = "selection-popup";
    const customSections = doc.createElement("div");
    customSections.className = "custom-sections";
    popup.append(customSections);
    (doc.body as HTMLElement).append(popup);
    popups.push(popup);
    return { customSections };
  }

  /** 按 Zotero 自己的派发路径（`Reader._dispatchEvent`）把事件交给插件注册的 handler。 */
  function dispatchSelectionPopup(
    target: { customSections: HTMLElement },
    annotation: SelectionAnnotation,
  ): HTMLElement {
    const doc: Document = readerWindow().document;
    let finished = false;
    const append = (...nodes: Array<Node | string>) => {
      if (finished) {
        throw new Error("append 必须在事件处理中同步调用");
      }
      const section = doc.createElement("div");
      section.className = "section";
      section.append(...nodes);
      target.customSections.append(section);
    };
    (Zotero.Reader as any)._dispatchEvent({
      type: "renderTextSelectionPopup",
      reader,
      doc,
      params: { annotation },
      append,
    });
    finished = true;
    const trigger =
      target.customSections.querySelector<HTMLElement>(".section button");
    expect(trigger, "划选弹窗里没有「问 AI」按钮").to.exist;
    return trigger as HTMLElement;
  }

  async function waitForSection(): Promise<HTMLElement> {
    const itemDetails = await waitForElement<HTMLElement>(
      () =>
        win.document.querySelector(
          `item-details[data-tab-id="${reader.tabID}"]`,
        ) as HTMLElement | null,
      20000,
      "上下文面板 item-details",
    );
    const section = await waitForElement<HTMLElement>(
      () =>
        itemDetails.querySelector(
          'item-pane-custom-section[data-pane$="aisidebar"]',
        ) as HTMLElement | null,
      20000,
      "AI Helper section",
    );
    await until(
      () => section.querySelector(".zah-sidebar textarea") !== null,
      "AI Helper section 里没有挂上侧边栏",
      { timeoutMs: 20000 },
    );
    return section;
  }

  function paneParent(section: HTMLElement): HTMLElement {
    const itemDetails = section.closest("item-details") as HTMLElement;
    const pane = itemDetails?.querySelector<HTMLElement>("#zotero-view-item");
    expect(pane, "上下文面板缺少滚动容器 #zotero-view-item").to.exist;
    return pane as HTMLElement;
  }

  /**
   * Zotero 的「激活 section」= 走 sidenav 的点击 → `scrollToPane` 把这个 pane 滚到上下文面板
   * 可视区顶部，并补足它下方的滚动空间（`--min-scroll-height`）。只看「在可视区内」不够：
   * 聚焦输入区也会把 section 带进视口。
   */
  function sectionScrolledToTop(section: HTMLElement): boolean {
    const pane = paneParent(section);
    if (!pane.style.getPropertyValue("--min-scroll-height")) {
      return false;
    }
    const paneRect = pane.getBoundingClientRect();
    const rect = section.getBoundingClientRect();
    return (
      pane.scrollTop > 0 &&
      rect.top >= paneRect.top - 1 &&
      rect.top < paneRect.bottom - 1
    );
  }

  function collapsibleOf(section: HTMLElement): HTMLElement {
    return section.querySelector("collapsible-section") as HTMLElement;
  }

  function headOf(section: HTMLElement): HTMLElement {
    return collapsibleOf(section).querySelector(".head") as HTMLElement;
  }

  function bodyOf(section: HTMLElement): HTMLElement {
    return collapsibleOf(section).querySelector(
      '[data-type="body"]',
    ) as HTMLElement;
  }

  function twistyOf(section: HTMLElement): HTMLElement {
    return collapsibleOf(section).querySelector(".twisty") as HTMLElement;
  }

  function sidebarOf(section: HTMLElement): HTMLElement {
    return section.querySelector(".zah-sidebar") as HTMLElement;
  }

  /** 头部与内容之间的间距由 Zotero 的 flex gap 决定，两种状态下都能量到。 */
  function headGapOf(section: HTMLElement): number {
    return box(bodyOf(section)).top - box(headOf(section)).bottom;
  }

  function clickOn(target: HTMLElement): void {
    target.dispatchEvent(
      new win.MouseEvent("click", { bubbles: true, detail: 1 }),
    );
  }

  /** 侧边栏高度口径同 `test/e2e/readerPane.test.ts` 的 `expectSidebarFillsPane`：条目面板可视高 − header − 8。 */
  function expectedSidebarHeight(section: HTMLElement): number {
    return (
      paneParent(section).clientHeight -
      headOf(section).getBoundingClientRect().height -
      SECTION_BOTTOM_MARGIN_PX
    );
  }

  function measureSection(section: HTMLElement): string {
    const pane = paneParent(section);
    return JSON.stringify({
      pane: {
        ...box(pane),
        clientHeight: pane.clientHeight,
        scrollHeight: pane.scrollHeight,
        scrollTop: pane.scrollTop,
      },
      expectedSidebar: expectedSidebarHeight(section),
      open: collapsibleOf(section).hasAttribute("open"),
      openHeight:
        collapsibleOf(section).style.getPropertyValue("--open-height"),
      bodyMaxHeight: win.getComputedStyle(bodyOf(section)).maxHeight,
      section: box(section),
      head: box(headOf(section)),
      body: box(bodyOf(section)),
      sidebar: box(sidebarOf(section)),
    });
  }

  /**
   * 环境对齐（每条都必须能失败）：标准模式、Zotero 基础样式表已载入且生效、产品样式表生效、
   * header 贴住 section 顶边、条目面板真的能滚——否则下面的几何在错前提上也会「恰好通过」。
   */
  function expectEnvironmentAligned(section: HTMLElement): void {
    expect(
      win.document.compatMode,
      `探针文档不是标准模式：compatMode=${win.document.compatMode}`,
    ).to.equal("CSS1Compat");
    const doc = win.document as Document;
    const zoteroSheet = Array.from(doc.styleSheets).find((sheet) =>
      (sheet.href ?? "").startsWith("chrome://zotero/skin/zotero.css"),
    );
    expect(
      zoteroSheet,
      "Zotero 基础样式表未载入：主窗口里找不到 chrome://zotero/skin/zotero.css",
    ).to.exist;
    expect(
      zoteroSheet!.cssRules.length,
      "Zotero 基础样式表没有生效：读不到任何规则",
    ).to.be.above(0);
    expect(
      win.getComputedStyle(sidebarOf(section)).display,
      "侧边栏不是 flex 容器：产品样式表未生效",
    ).to.equal("flex");
    const headTop = box(headOf(section)).top - box(section).top;
    expect(
      Math.abs(headTop),
      `section 顶部内边距没被收掉：产品样式表的 :has 锚点没生效 ${measureSection(section)}`,
    ).to.be.at.most(HEIGHT_TOLERANCE_PX);
    const pane = paneParent(section);
    expect(
      pane.scrollHeight,
      `前提不成立：条目面板没有滚动空间 ${measureSection(section)}`,
    ).to.be.above(pane.clientHeight);
  }

  /** 前提：section 在条目面板可视区外——不滚就看不到，「滚进视野」才有意义。 */
  function sectionOutOfView(section: HTMLElement): boolean {
    const paneRect = box(paneParent(section));
    const rect = box(section);
    return rect.top >= paneRect.bottom || rect.bottom <= paneRect.top;
  }

  /** 前提：section 只剩 header（点它自己的 twisty 折叠，走 Zotero 的折叠路径）。 */
  async function expectCollapsedSection(
    section: HTMLElement,
    label: string,
  ): Promise<void> {
    const expected = box(headOf(section)).height + headGapOf(section);
    await until(
      () => Math.abs(box(section).height - expected) <= HEIGHT_TOLERANCE_PX,
      `${label}：section 没有收成只剩 header ${measureSection(section)}`,
      { timeoutMs: 5000 },
    );
    const value = measureSection(section);
    expect(
      collapsibleOf(section).hasAttribute("open"),
      `${label}：section 仍标记为展开 ${value}`,
    ).to.equal(false);
    expect(
      box(bodyOf(section)).height,
      `${label}：折叠后内容区还占着高度 ${value}`,
    ).to.be.at.most(HEIGHT_TOLERANCE_PX);
  }

  /**
   * 「屏幕上正好被它占满」的四条：高度按 `readerPane.test.ts` 的口径、内容区没被折叠的
   * `max-height` 裁着（真的展开了）、section 完全在条目面板可视区里、下方只留 `SECTION_BOTTOM_MARGIN_PX`。
   * 展开走 Zotero 自己的 `max-height` 过渡，所以量之前要等它落定。
   */
  function fillsPane(section: HTMLElement): boolean {
    const paneRect = box(paneParent(section));
    const rect = box(section);
    const sidebarHeight = box(sidebarOf(section)).height;
    return (
      Math.abs(sidebarHeight - expectedSidebarHeight(section)) <=
        HEIGHT_TOLERANCE_PX &&
      Math.abs(box(bodyOf(section)).height - sidebarHeight) <=
        HEIGHT_TOLERANCE_PX &&
      rect.top >= paneRect.top - HEIGHT_TOLERANCE_PX &&
      rect.bottom <= paneRect.bottom + HEIGHT_TOLERANCE_PX &&
      paneRect.bottom - rect.bottom <= SECTION_BOTTOM_MARGIN_PX
    );
  }

  async function expectSectionFillsPane(
    section: HTMLElement,
    label: string,
  ): Promise<void> {
    try {
      await until(
        () => fillsPane(section),
        `${label}：section 没有占满条目面板可视区`,
        {
          timeoutMs: 10000,
        },
      );
    } catch (error) {
      throw new Error(
        `${(error as Error).message} ${measureSection(section)}`,
        {
          cause: error,
        },
      );
    }
    const value = measureSection(section);
    const expected = expectedSidebarHeight(section);
    const paneRect = box(paneParent(section));
    const rect = box(section);
    const sidebarHeight = box(sidebarOf(section)).height;
    expect(
      Math.abs(sidebarHeight - expected),
      `${label}：侧边栏高度不是「条目面板可视高 − header − 余量」（期望 ${expected}）${value}`,
    ).to.be.at.most(HEIGHT_TOLERANCE_PX);
    expect(
      box(bodyOf(section)).height,
      `${label}：内容区被折叠的 max-height 裁着，section 没有真的展开 ${value}`,
    ).to.be.at.least(sidebarHeight - HEIGHT_TOLERANCE_PX);
    expect(
      rect.top,
      `${label}：section 被滚过了条目面板可视区顶边 ${value}`,
    ).to.be.at.least(paneRect.top - HEIGHT_TOLERANCE_PX);
    expect(
      rect.bottom,
      `${label}：section 底边超出条目面板可视区 ${value}`,
    ).to.be.at.most(paneRect.bottom + HEIGHT_TOLERANCE_PX);
    expect(
      paneRect.bottom - rect.bottom,
      `${label}：section 没有占满一屏，下方余量超过 ${SECTION_BOTTOM_MARGIN_PX}px ${value}`,
    ).to.be.at.most(SECTION_BOTTOM_MARGIN_PX);
    expect(
      collapsibleOf(section).hasAttribute("open"),
      `${label}：section 没有标记为展开 ${value}`,
    ).to.equal(true);
  }

  /**
   * 等条目面板的滚动停下来：连续两次取样相同才算稳定。平滑滚动中途取样会让前后的对比失真。
   */
  async function waitForScrollSettled(pane: HTMLElement): Promise<void> {
    let last = Number.NaN;
    await until(
      () => {
        const current = pane.scrollTop;
        const settled = current === last;
        last = current;
        return settled;
      },
      "条目面板的滚动没有稳定下来",
      { timeoutMs: 5000, intervalMs: 60 },
    );
  }

  function composerTextarea(section: HTMLElement): HTMLTextAreaElement {
    const textarea =
      section.querySelector<HTMLTextAreaElement>(".zah-textarea");
    expect(textarea, "输入区缺少 textarea").to.exist;
    return textarea as HTMLTextAreaElement;
  }

  function chipLabel(section: HTMLElement): string {
    return (
      section.querySelector(".zah-selection-chip-label")?.textContent ?? ""
    );
  }

  /** 输入草稿里有没有选中文字看 chip 行的 `hidden`：移除后 label 文本会留着。 */
  function chipRowHidden(section: HTMLElement): boolean {
    const row = section.querySelector<HTMLElement>(".zah-chips");
    expect(row, "输入区缺少 chip 行").to.exist;
    return Boolean((row as HTMLElement).hidden);
  }

  function chipTitle(section: HTMLElement): string {
    return (
      section.querySelector(".zah-selection-chip")?.getAttribute("title") ?? ""
    );
  }

  function streaming(section: HTMLElement): string {
    const slot = section.querySelector<HTMLElement>(".zah-send-slot");
    return slot?.dataset.streaming ?? "";
  }

  function answerText(section: HTMLElement): string {
    const bodies = section.querySelectorAll(".zah-answer-body");
    const last = bodies[bodies.length - 1] as HTMLElement | undefined;
    return (last?.textContent ?? "").trim();
  }

  function send(section: HTMLElement, text: string): void {
    const textarea = composerTextarea(section);
    textarea.value = text;
    textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
    const button = section.querySelector<HTMLButtonElement>(".zah-send");
    expect(button, "输入区缺少发送按钮").to.exist;
    (button as HTMLButtonElement).click();
  }

  async function conversationFile(): Promise<ConversationDocument> {
    await until(
      async () =>
        (await loadConversationDocument(attachment.key)).status === "loaded",
      "对话没有落盘",
      { timeoutMs: 15000 },
    );
    const loaded = await loadConversationDocument(attachment.key);
    return loaded.document as ConversationDocument;
  }

  it("S2-2.1–2.6 / S2-1.2 面板收起时点击「问 AI」展开并激活侧边栏，提问基于选中文字，流式中再次划选只改输入草稿", async function () {
    // 前提：上下文面板收起（Zotero 的默认状态；别的用例可能把它留在展开）。
    await setContextPaneCollapsed(win, true);
    await openReader();
    await waitForPdfJs(reader, 2);

    // 阅读器停在第二页：页码断言才有意义，第 1 页与默认值重合。
    await showPage(2);
    expect(
      win.ZoteroContextPane.collapsed,
      "S2-2.1 前提不成立：上下文面板没有收起",
    ).to.equal(true);

    const popup = mountSelectionPopup();
    const annotation = await annotationForPage(currentPage(pdfViewerApp()));
    expect(annotation.text, "第 2 页的正文不是标记句").to.equal(SELECTION_TEXT);
    const trigger = dispatchSelectionPopup(popup, annotation);
    expect(trigger.textContent, "划选弹窗里的入口文案不对").to.equal("问 AI");
    expect(trigger.title, "「问 AI」按钮没有带选中文字的页码").to.contain(
      "第 2 页",
    );
    expect(
      win.ZoteroContextPane.collapsed,
      "只渲染划选弹窗就把上下文面板展开了",
    ).to.equal(true);

    trigger.click();

    // S2-2.2 点击后展开并激活 AI Helper。
    await until(
      () => win.ZoteroContextPane.collapsed === false,
      "点击「问 AI」后上下文面板没有展开",
      { timeoutMs: 10000 },
    );
    const section = await waitForSection();
    await until(
      () => sectionScrolledToTop(section),
      "点击「问 AI」后 AI Helper section 没有被滚到上下文面板可视区",
      { timeoutMs: 10000 },
    );

    // S2-2.3 选中文字 chip 带正确页码。
    const textarea = composerTextarea(section);
    await until(
      () => chipLabel(section) !== "",
      "输入区没有出现选中文字 chip",
      { timeoutMs: 10000 },
    );
    expect(chipLabel(section), "chip 的页码不对").to.equal(
      "选中文字 · 第 2 页",
    );
    expect(chipTitle(section), "chip 摘要不是第 2 页的选中文字").to.contain(
      `第 2 页 · ${SELECTION_TEXT}`,
    );

    // S2-2.4 输入区聚焦。
    const active = win.document.activeElement as HTMLElement | null;
    expect(
      active === textarea,
      `点击「问 AI」后输入区没有聚焦：activeElement=${describeNode(active)}`,
    ).to.equal(true);

    // S2-2.5 此时请求计数为 0：展开、激活、写输入草稿都没有发出任何一轮。
    // 先给一个宽限窗口再断言，否则「点了就发」的回归会落到后面的断言上。
    await Zotero.Promise.delay(1200);
    expect(
      section.querySelectorAll(".zah-question").length,
      "还没提问就有一轮提问：点击「问 AI」自己发了请求",
    ).to.equal(0);
    expect(
      section.querySelectorAll(".zah-answer-body").length,
      "还没提问就有回答",
    ).to.equal(0);

    // S2-1.2 提问 → 回答来自选中文字（服务端按选中文字里的标记句分派）。
    const expected = selectionAnswerChunks(
      1,
      MARKER_ANSWERS[SELECTION_TEXT],
      SELECTION_PAGE_TEXT_PRESENT,
    );
    send(section, QUESTION);

    await until(
      () => answerText(section).includes(SELECTION_PAGE_TEXT_PRESENT),
      "划选提问的请求体没有带上所在页的页文本：回答里没有假服务回显的页文本证据",
      { timeoutMs: 20000 },
    );
    await until(
      () => answerText(section) === expected[0],
      "回答的第一块不是「第 1 次请求」：点击「问 AI」或写草稿时发过请求",
      { timeoutMs: 20000 },
    );
    expect(
      streaming(section),
      "前提不成立：回答已经结束，流式窗口没了",
    ).to.equal("true");

    // S2-2.6 流式中再次划选：只改输入草稿，不打断当前回答。
    const secondPopup = mountSelectionPopup();
    const firstPage = await annotationForPage(1);
    expect(firstPage.text, "第 1 页的正文不是夹具里的第一页文本").to.equal(
      FIRST_PAGE_TEXT,
    );
    dispatchSelectionPopup(secondPopup, firstPage).click();

    await until(
      () => chipLabel(section) === "选中文字 · 第 1 页",
      "流式中再次划选没有改输入草稿",
      { timeoutMs: 10000 },
    );
    expect(textarea.value, "流式中再次划选改动了输入正文").to.equal("");
    expect(
      section.querySelectorAll(".zah-question").length,
      "流式中再次划选又发了一轮",
    ).to.equal(1);
    expect(streaming(section), "流式中再次划选打断了当前回答").to.equal("true");

    await until(() => streaming(section) === "false", "回答没有结束", {
      timeoutMs: 20000,
    });
    expect(
      answerText(section),
      "S2-1.2 回答不是基于选中文字：请求里没有选中文字的标记句",
    ).to.contain(MARKER_ANSWERS[SELECTION_TEXT]);
    expect(answerText(section), "S2-2.6 流式中再次划选打断了当前回答").to.equal(
      expected.join(""),
    );

    // 落盘材料记的也是第 2 页的选中文字。
    const loaded = await conversationFile();
    const conversation = loaded.conversations.find(
      (candidate) => candidate.id === loaded.activeConversationId,
    );
    expect(conversation, "对话文件里没有当前对话").to.exist;
    const question = conversation?.turns.find(
      (turn): turn is QuestionTurn => turn.kind === "question",
    );
    expect(question?.material.selection?.pageNumbers).to.deep.equal([2]);
    expect(question?.material.selection?.text).to.equal(SELECTION_TEXT);
  });

  it("S2-9.7 侧边栏折叠时点击「问 AI」展开 section、滚进视野并正好占满一屏，选中文字进输入草稿", async function () {
    await setContextPaneCollapsed(win, false);
    await openReader();
    await waitForPdfJs(reader, 2);
    await showPage(2);
    const section = await waitForSection();
    expectEnvironmentAligned(section);

    // 前提：section 折叠、且不在可视区里——不展开、不滚就看不到。
    clickOn(twistyOf(section));
    await expectCollapsedSection(section, "折叠后");
    expect(
      sectionOutOfView(section),
      `前提不成立：折叠的 section 已在可视区里 ${measureSection(section)}`,
    ).to.equal(true);
    await setContextPaneCollapsed(win, true);

    const popup = mountSelectionPopup();
    const annotation = await annotationForPage(2);
    expect(annotation.text, "第 2 页的正文不是标记句").to.equal(SELECTION_TEXT);
    dispatchSelectionPopup(popup, annotation).click();

    await until(
      () => win.ZoteroContextPane.collapsed === false,
      "点击「问 AI」后上下文面板没有展开",
      { timeoutMs: 10000 },
    );
    // 展开上下文面板会重渲染 section，重新取一次。
    const revealed = await waitForSection();
    await until(
      () => sectionScrolledToTop(revealed),
      "点击「问 AI」后折叠的 section 没有被展开并滚到上下文面板可视区",
      { timeoutMs: 10000 },
    );
    await expectSectionFillsPane(revealed, "点击「问 AI」后");

    // 选中文字进输入草稿，与折叠前点「问 AI」一致（口径同 S2-2.1–2.6）。
    await until(
      () => !chipRowHidden(revealed) && chipLabel(revealed) !== "",
      "输入区没有出现选中文字 chip",
      { timeoutMs: 10000 },
    );
    expect(chipLabel(revealed), "chip 的页码不对").to.equal(
      "选中文字 · 第 2 页",
    );
    expect(chipTitle(revealed), "chip 摘要不是第 2 页的选中文字").to.contain(
      `第 2 页 · ${SELECTION_TEXT}`,
    );
    const textarea = composerTextarea(revealed);
    const active = win.document.activeElement as HTMLElement | null;
    expect(
      active === textarea,
      `点击「问 AI」后输入区没有聚焦：activeElement=${describeNode(active)}`,
    ).to.equal(true);
  });

  it("S2-9.8 侧边栏已展开且在视野内时点击「问 AI」不产生额外滚动", async function () {
    await setContextPaneCollapsed(win, false);
    await openReader();
    await waitForPdfJs(reader, 2);
    const section = await waitForSection();
    expectEnvironmentAligned(section);
    const pane = paneParent(section);

    // 第一次划选：section 已展开，点击把它滚进视野并稳定下来。
    const annotation = await annotationForPage(currentPage(pdfViewerApp()));
    expect(annotation.text, "第 1 页的正文不是夹具里的第一页文本").to.equal(
      FIRST_PAGE_TEXT,
    );
    dispatchSelectionPopup(mountSelectionPopup(), annotation).click();
    await until(
      () => !chipRowHidden(section) && chipLabel(section) !== "",
      "第一次点击后输入区没有出现选中文字 chip",
      { timeoutMs: 10000 },
    );
    await until(
      () => sectionScrolledToTop(section),
      "第一次点击后 section 没有滚到上下文面板可视区",
      { timeoutMs: 10000 },
    );
    await expectSectionFillsPane(section, "第一次点击后");
    await waitForScrollSettled(pane);
    const scrollTop = pane.scrollTop;
    const sectionTop = box(section).top;
    expect(scrollTop, "前提不成立：section 没有被滚进视野").to.be.above(0);

    // 清掉输入草稿里的选中文字，再划选同一段文字点「问 AI」：此时 section 已展开、已在视野内。
    section.querySelector<HTMLElement>(".zah-selection-chip-remove")?.click();
    await until(
      () => chipRowHidden(section),
      "清掉选中文字后 chip 行没有隐藏",
      {
        timeoutMs: 5000,
      },
    );
    expect(
      collapsibleOf(section).hasAttribute("open"),
      `前提不成立：section 不是展开状态 ${measureSection(section)}`,
    ).to.equal(true);

    // 条目面板一次都不该滚：scrollTop 相同可能只是「先滚走又滚回来」，所以同时数 scroll 事件。
    let scrollEvents = 0;
    const onScroll = () => {
      scrollEvents += 1;
    };
    pane.addEventListener("scroll", onScroll);
    try {
      dispatchSelectionPopup(mountSelectionPopup(), annotation).click();
      await until(
        () => !chipRowHidden(section),
        "第二次点击后输入区没有出现选中文字 chip",
        { timeoutMs: 10000 },
      );
    } finally {
      pane.removeEventListener("scroll", onScroll);
    }

    const value = measureSection(section);
    expect(
      scrollEvents,
      `已展开时点击「问 AI」让条目面板滚动了 ${scrollEvents} 次 ${value}`,
    ).to.equal(0);
    expect(
      pane.scrollTop,
      `已展开时点击「问 AI」产生了额外滚动 ${value}`,
    ).to.equal(scrollTop);
    expect(
      Math.abs(box(section).top - sectionTop),
      `已展开时点击「问 AI」让 section 位置变了 ${value}`,
    ).to.be.at.most(HEIGHT_TOLERANCE_PX);
    await expectSectionFillsPane(section, "第二次点击后");
  });
});
