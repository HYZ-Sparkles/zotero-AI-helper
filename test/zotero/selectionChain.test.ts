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

function decodeBase64(win: any, base64: string): Uint8Array {
  const binary = win.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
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

describe("S2-2.1–2.6 / S2-1.2 划选「问 AI」全链路", function () {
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

  async function waitForPdfJs(): Promise<any> {
    await until(
      () => pdfViewerApp()?.pdfDocument != null,
      "阅读器的 pdf.js 没有就绪：`_primaryView._iframeWindow.PDFViewerApplication.pdfDocument` 取不到",
      { timeoutMs: 20000 },
    );
    const app = pdfViewerApp();
    expect(app.pdfDocument.numPages, "前提不成立：夹具 PDF 不是两页").to.equal(
      2,
    );
    return app;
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
    const app = await waitForPdfJs();

    // 阅读器停在第二页：页码断言才有意义，第 1 页与默认值重合。
    // pdf.js 刚就绪时第一次设页码会不生效（实测偶发），所以按等待重试。
    await until(
      () => {
        const current = pdfViewerApp();
        if (!current) {
          return false;
        }
        if (currentPage(current) === 2) {
          return true;
        }
        current.page = 2;
        return false;
      },
      "阅读器没有翻到第二页",
      { timeoutMs: 20000, intervalMs: 200 },
    );
    expect(
      win.ZoteroContextPane.collapsed,
      "S2-2.1 前提不成立：上下文面板没有收起",
    ).to.equal(true);

    const popup = mountSelectionPopup();
    const annotation = await annotationForPage(currentPage(app));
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
});
