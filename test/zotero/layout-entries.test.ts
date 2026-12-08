// S2-9 / S2-6：真实阅读器的上下文面板里的三段布局（输入区贴底）、header 加号与独立阅读器窗口的入口。
// 布局断言的环境对齐见 docs/agents/code-style.md「布局/几何探针的忠实性」。
import type { ConversationDocument } from "../../src/modules/conversation/schema";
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
import { ANSWER_SERVER_PORT } from "../../scripts/answerServerPort.mjs";
import { until } from "./harness";

const PDF_BASE64 =
  "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAzMDAgMjAwXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA0OSA+PgpzdHJlYW0KQlQgL0YxIDE4IFRmIDMwIDEwMCBUZCAoWkFIIHJlcHJvIHBhZ2Ugb25lKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyNDEgMDAwMDAgbiAKMDAwMDAwMDM0MCAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDYgL1Jvb3QgMSAwIFIgPj4Kc3RhcnR4cmVmCjQxMAolJUVPRgo=";

/** 把上方原生 section 撑到超过上下文面板高度；压不过的话「贴底」在任何实现下都会恒真。 */
const ABSTRACT = Array.from(
  { length: 40 },
  (_, index) =>
    `第 ${index + 1} 句摘要，用来把上方原生 section 撑到超过上下文面板高度。`,
).join("");

const ANSWER_BASE_URL = `http://127.0.0.1:${ANSWER_SERVER_PORT}/v1`;
const PROFILE_NAME = "node 假服务 · 布局与入口";
const FIRST_QUESTION = "这篇文献的结论是什么？";
const SECOND_QUESTION = "换个说法：它的方法是什么？";
const THIRD_QUESTION = "再问一句：它用了哪些实验？";

function decodeBase64(win: any, base64: string): Uint8Array {
  const binary = win.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function waitFor<T>(
  probe: () => T | null | undefined,
  timeout: number,
  label: string,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const value = probe();
    if (value) {
      return value as T;
    }
    if (Date.now() - start > timeout) {
      throw new Error(`等待超时：${label}`);
    }
    await Zotero.Promise.delay(100);
  }
}

interface Box {
  top: number;
  bottom: number;
  height: number;
  width: number;
  left: number;
  right: number;
}

function box(element: Element): Box {
  const rect = element.getBoundingClientRect();
  return {
    top: Math.round(rect.top),
    bottom: Math.round(rect.bottom),
    height: Math.round(rect.height),
    width: Math.round(rect.width),
    left: Math.round(rect.left),
    right: Math.round(rect.right),
  };
}

interface ReaderPanel {
  section: HTMLElement;
  itemDetails: HTMLElement;
}

describe("S2-9 / S2-6 布局与入口", function () {
  this.timeout(120000);

  let win: any;
  let doc: Document;
  let original: ProfilesDocument;
  let originalLastProfileId = "";
  let hadAddonGlobal = false;
  let parent: any = null;
  let attachment: any = null;
  let filePath = "";
  let tabReader: any = null;
  const windowReaders: Array<{ reader: any; window: any }> = [];

  before(async function () {
    const instance = (Zotero as any).ZoteroAIHelper;
    expect(instance, "插件实例未挂到 Zotero 全局").to.exist;
    hadAddonGlobal = Object.prototype.hasOwnProperty.call(globalThis, "addon");
    if (!hadAddonGlobal) {
      Object.defineProperty(globalThis, "addon", {
        value: instance,
        configurable: true,
        writable: true,
      });
    }
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    doc = win.document as Document;

    original = await readProfiles();
    originalLastProfileId = readLastProfileId();

    const profile = createProfile({
      name: PROFILE_NAME,
      baseURL: ANSWER_BASE_URL,
      keyCipher: "seam2-layout-entries",
    });
    const model = createModel({
      modelName: "seam2-echo",
      displayName: "Seam2 布局与入口",
      multimodal: false,
    });
    let document = upsertProfile(emptyProfilesDocument(), profile);
    document = upsertModel(document, profile.id, model);
    document = setDefaultModel(document, profile.id, model.id);
    await writeProfiles(document);
    writeLastProfileId(profile.id);
  });

  after(async function () {
    await writeProfiles(original);
    writeLastProfileId(originalLastProfileId);
    if (!hadAddonGlobal) {
      Reflect.deleteProperty(globalThis, "addon");
    }
  });

  afterEach(async function () {
    for (const entry of windowReaders.splice(0)) {
      try {
        entry.reader.close();
      } catch {
        // 窗口已被用例自己关掉
      }
      await until(() => entry.window.closed, "独立阅读器窗口没有关掉", {
        timeoutMs: 10000,
      });
    }
    doc.querySelector(".zah-conversation-list")?.remove();
    try {
      tabReader?.close();
    } catch {
      // 阅读器已被用例自己关掉
    }
    tabReader = null;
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
    for (const style of Array.from<Element>(
      doc.querySelectorAll("link[data-zah-style]"),
    )) {
      style.remove();
    }
  });

  async function createPdfAttachment(label: string): Promise<any> {
    parent = new Zotero.Item("journalArticle");
    parent.libraryID = Zotero.Libraries.userLibraryID;
    parent.setField("title", label);
    parent.setField("abstractNote", ABSTRACT);
    await parent.saveTx();

    filePath = PathUtils.join(
      (PathUtils as any).tempDir,
      `zah-layout-entries-${Date.now()}.pdf`,
    );
    await IOUtils.write(filePath, decodeBase64(win, PDF_BASE64));
    attachment = await Zotero.Attachments.linkFromFile({
      file: filePath,
      parentItemID: parent.id,
      title: "layout-entries.pdf",
      contentType: "application/pdf",
    });
    return attachment;
  }

  /** 主窗口 tab 里的真实阅读器 + 它的上下文面板 section。 */
  async function openReaderPanel(label: string): Promise<ReaderPanel> {
    await createPdfAttachment(label);
    tabReader = await Zotero.Reader.open(attachment.id);
    await tabReader._initPromise;
    if (win.ZoteroContextPane?.collapsed) {
      win.ZoteroContextPane.collapsed = false;
    }

    const itemDetails = (await waitFor(
      () =>
        doc.querySelector(
          `item-details[data-tab-id="${tabReader.tabID}"]`,
        ) as HTMLElement | null,
      30000,
      "上下文面板 item-details",
    )) as HTMLElement;
    const section = (await waitFor(
      () =>
        itemDetails.querySelector(
          'item-pane-custom-section[data-pane$="aisidebar"]',
        ) as HTMLElement | null,
      30000,
      "AI Helper section",
    )) as HTMLElement;
    await waitFor(
      () => section.querySelector(".zah-sidebar textarea"),
      20000,
      "输入区",
    );
    return { section, itemDetails };
  }

  function composerOf(section: HTMLElement): HTMLElement {
    return section.querySelector<HTMLElement>(".zah-composer") as HTMLElement;
  }

  function textareaOf(section: HTMLElement): HTMLTextAreaElement {
    return section.querySelector<HTMLTextAreaElement>(
      ".zah-composer textarea",
    ) as HTMLTextAreaElement;
  }

  function typeDraft(text: string, textarea: HTMLTextAreaElement): void {
    textarea.value = text;
    textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
  }

  async function sendQuestion(
    section: HTMLElement,
    text: string,
  ): Promise<void> {
    const before = section.querySelectorAll(".zah-answer-body").length;
    typeDraft(text, textareaOf(section));
    const send = section.querySelector<HTMLButtonElement>(".zah-send");
    expect(send, "输入区缺少发送按钮").to.exist;
    send!.click();
    await until(
      () => section.querySelectorAll(".zah-answer-body").length > before,
      `提问没有得到回答：${text}`,
      { timeoutMs: 15000 },
    );
  }

  function questionTexts(section: HTMLElement): string[] {
    return Array.from<Element>(
      section.querySelectorAll(".zah-question-text"),
    ).map((node) => node.textContent?.trim() ?? "");
  }

  async function storedDocument(
    key: string,
  ): Promise<ConversationDocument | null> {
    const loaded = await loadConversationDocument(key);
    return loaded.status === "loaded"
      ? (loaded.document as ConversationDocument)
      : null;
  }

  async function expectStoredDocument(
    key: string,
  ): Promise<ConversationDocument> {
    const document = await storedDocument(key);
    expect(document, "对话文件读不回来").to.exist;
    return document as ConversationDocument;
  }

  interface ListedConversations {
    ids: string[];
    current: string;
  }

  /** 经 section 标题打开对话列表：新建对话是否堆积、当前对话是谁都从这里读。 */
  async function listConversations(
    section: HTMLElement,
  ): Promise<ListedConversations> {
    const title = (await waitFor(
      () =>
        section.querySelector<HTMLElement>("collapsible-section .head .title"),
      10000,
      "section 头部标题",
    )) as HTMLElement;
    title.dispatchEvent(
      new win.MouseEvent("click", { bubbles: true, detail: 1 }),
    );
    const popover = (await waitFor(
      () =>
        doc.querySelector<HTMLElement>(
          ".zah-conversation-list",
        ) as HTMLElement | null,
      5000,
      "对话列表 popover",
    )) as HTMLElement;
    const items = Array.from<HTMLElement>(
      popover.querySelectorAll(".zah-conversation-item"),
    );
    const listed: ListedConversations = {
      ids: items.map((item) => item.dataset.conversationId ?? ""),
      current:
        items.find((item) => item.getAttribute("aria-selected") === "true")
          ?.dataset.conversationId ?? "",
    };
    const focused = items.find(
      (item) => item.dataset.conversationId === listed.current,
    );
    (focused ?? items[0])?.dispatchEvent(
      new win.KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    await until(
      () => doc.querySelector(".zah-conversation-list") === null,
      "对话列表没有关掉",
      { timeoutMs: 5000 },
    );
    return listed;
  }

  /** header 加号是 Zotero 自己渲染的 XUL toolbarbutton：用可信鼠标事件点它的中心。 */
  async function clickHeaderPlus(section: HTMLElement): Promise<void> {
    const button = (await waitFor(
      () =>
        section.querySelector<HTMLElement>(
          "collapsible-section .head .newConversation",
        ),
      10000,
      "header 加号",
    )) as HTMLElement;
    button.scrollIntoView({ block: "center" });
    await Zotero.Promise.delay(100);
    const rect = box(button);
    expect(
      rect.width > 0 && rect.height > 0,
      `header 加号没有可点击的尺寸 ${JSON.stringify(rect)}`,
    ).to.equal(true);
    expect(
      rect.top >= 0 && rect.bottom <= win.innerHeight,
      `header 加号不在视口内，可信鼠标事件打不到它 ${JSON.stringify({
        rect,
        innerHeight: win.innerHeight,
      })}`,
    ).to.equal(true);
    const centerX = Math.round(rect.left + rect.width / 2);
    const centerY = Math.round(rect.top + rect.height / 2);
    win.windowUtils.sendMouseEvent(
      "mousedown",
      centerX,
      centerY,
      0,
      1,
      0,
      false,
      0,
      0,
      true,
    );
    win.windowUtils.sendMouseEvent(
      "mouseup",
      centerX,
      centerY,
      0,
      1,
      0,
      false,
      0,
      0,
      true,
    );
  }

  /**
   * 真实选择弹窗：Zotero 10 把 PDF.js 放在阅读器里的嵌套 iframe（`pdf/web/viewer.html`），
   * 在文字层上做一次可信鼠标拖选，阅读器自己弹出选择弹窗并渲染插件扩展位。
   */
  async function openSelectionPopup(
    reader: any,
    label: string,
  ): Promise<HTMLElement> {
    const readerWindow = await waitFor(
      () => reader._iframeWindow ?? null,
      30000,
      `${label}的阅读器 iframe`,
    );
    const readerDoc = readerWindow.document as Document;
    const pdfFrame = await waitFor(
      () =>
        readerDoc.querySelector<HTMLIFrameElement>("#primary-view iframe") ??
        null,
      30000,
      `${label}的 PDF 视图 iframe`,
    );
    const pdfWindow = await waitFor(
      () => pdfFrame.contentWindow ?? null,
      30000,
      `${label}的 PDF 视图窗口`,
    );
    const span = (await waitFor(
      () =>
        pdfFrame.contentDocument?.querySelector<HTMLElement>(".textLayer span"),
      30000,
      `${label}的文字层片段`,
    )) as HTMLElement;
    const rect = span.getBoundingClientRect();
    const middleY = Math.round(rect.top + rect.height / 2);
    const startX = Math.round(rect.left + 2);
    const endX = Math.round(rect.right - 2);
    const utils = pdfWindow.windowUtils;
    const drag = async (type: string, x: number): Promise<void> => {
      utils.sendMouseEvent(type, x, middleY, 0, 1, 0, false, 0, 0, true);
      await Zotero.Promise.delay(50);
    };
    await drag("mousedown", startX);
    await drag("mousemove", Math.round((startX + endX) / 2));
    await drag("mousemove", endX);
    await drag("mouseup", endX);
    return (await waitFor(
      () => readerDoc.querySelector<HTMLElement>(".selection-popup"),
      10000,
      `${label}的选择弹窗`,
    )) as HTMLElement;
  }

  describe("S2-9.4 输入区贴在侧边栏底部", function () {
    it("对话区撑满并自己滚动、输入区自身长高时，输入区底边始终与侧边栏底边对齐", async function () {
      const panel = await openReaderPanel("三段布局贴底探针");
      const section = panel.section;
      const sidebar = section.querySelector<HTMLElement>(".zah-sidebar");
      const wrap = sidebar?.querySelector<HTMLElement>(".zah-thread-wrap");
      const thread = sidebar?.querySelector<HTMLElement>(".zah-thread");
      const composer = composerOf(section);
      const textarea = textareaOf(section);
      expect(
        sidebar && wrap && thread && composer && textarea,
        "三段布局缺节点：侧边栏 / 对话区包裹 / 对话区 / 输入区",
      ).to.exist;

      // 环境对齐（每条都必须能失败）：标准模式、Zotero 基础样式表已载入、上方原生 section 压过上下文面板。
      expect(
        doc.compatMode,
        `探针文档不是标准模式：compatMode=${doc.compatMode}`,
      ).to.equal("CSS1Compat");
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

      const paneParent = panel.itemDetails.querySelector<HTMLElement>(
        "#zotero-view-item",
      ) as HTMLElement;
      const panesAbove = Array.from<Element>(paneParent.children).filter(
        (child) =>
          !(child as HTMLElement).hidden &&
          Boolean(
            child.compareDocumentPosition(section) &
            Node.DOCUMENT_POSITION_FOLLOWING,
          ),
      );
      const heightAbove = panesAbove.reduce(
        (total, child) => total + box(child).height,
        0,
      );
      const panelMeasure = JSON.stringify({
        paneHeight: paneParent.clientHeight,
        heightAbove,
        section: box(section),
        sidebar: box(sidebar!),
      });
      expect(
        heightAbove,
        `前提不成立：上方原生 section 总高未超过上下文面板 ${panelMeasure}`,
      ).to.be.above(paneParent.clientHeight);

      // 产品样式表真的生效，否则下面的几何只是裸 DOM 的默认布局。
      expect(
        win.getComputedStyle(sidebar!).display,
        "侧边栏不是 flex 容器：产品样式表未生效",
      ).to.equal("flex");
      expect(
        win.getComputedStyle(sidebar!).flexDirection,
        "侧边栏不是纵向排列：产品样式表未生效",
      ).to.equal("column");
      expect(
        win.getComputedStyle(composer).flexShrink,
        "输入区没有固定尺寸：会被对话区挤走",
      ).to.equal("0");
      expect(
        win.getComputedStyle(thread!).overflowY,
        "对话区不自己滚动：内容会顶走输入区",
      ).to.equal("auto");

      const measure = (label: string) =>
        JSON.stringify({
          label,
          section: box(section),
          sidebar: box(sidebar!),
          wrap: box(wrap!),
          thread: {
            box: box(thread!),
            scrollHeight: thread!.scrollHeight,
            clientHeight: thread!.clientHeight,
          },
          composer: box(composer),
          textarea: box(textarea),
        });
      const expectPinned = (label: string) => {
        const value = measure(label);
        expect(
          Math.abs(box(sidebar!).bottom - box(section).bottom),
          `${label}：侧边栏没有铺满上下文面板 ${value}`,
        ).to.be.at.most(1);
        expect(
          Math.abs(box(composer).bottom - box(sidebar!).bottom),
          `${label}：输入区底边离开了侧边栏底边 ${value}`,
        ).to.be.at.most(1);
        expect(
          Math.abs(box(composer).top - box(wrap!).bottom),
          `${label}：输入区与对话区之间出现缝隙或重叠 ${value}`,
        ).to.be.at.most(1);
      };

      expectPinned("空对话");

      // 对话区撑到溢出：假服务的回答太短，塞一段占位内容让对话区真的可滚动。
      const filler = doc.createElement("div");
      filler.style.cssText = "flex:0 0 auto;height:1600px;";
      thread!.append(filler);
      await Zotero.Promise.delay(50);
      expect(
        thread!.scrollHeight,
        `对话区没有撑到可滚动，贴底断言失去前提 ${measure("对话区撑满")}`,
      ).to.be.above(thread!.clientHeight);
      expectPinned("对话区撑满");
      const composerTopBeforeScroll = box(composer).top;
      thread!.scrollTop = thread!.scrollHeight;
      thread!.dispatchEvent(new win.Event("scroll"));
      await Zotero.Promise.delay(50);
      expectPinned("对话区滚到底");
      expect(
        box(composer).top,
        `对话区滚动把输入区一起带走了 ${measure("对话区滚到底")}`,
      ).to.equal(composerTopBeforeScroll);

      // 输入区自己变高（未知命令的内联提示行）：向上长，底边不动。
      const composerHeight = box(composer).height;
      typeDraft("/foo", textarea);
      textarea.dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
      await until(
        () => {
          const hint = composer.querySelector<HTMLElement>(
            ".zah-unknown-command",
          );
          return Boolean(hint && !hint.hidden);
        },
        `输入区没有出现未知命令提示 ${measure("输入区变高")}`,
        { timeoutMs: 5000 },
      );
      expect(
        box(composer).height,
        `输入区变高后输入区高度没有变化 ${measure("输入区变高")}`,
      ).to.be.above(composerHeight);
      expectPinned("输入区变高");
    });
  });

  describe("S2-6.1 / S2-6.2 header 加号与 /new 一致，空新建无操作", function () {
    it("真实点击加号新建空对话且旧对话保留；空对话时加号与 /new 都无操作；两条路径造出的对话记录一致", async function () {
      const panel = await openReaderPanel("header 加号探针");
      const section = panel.section;

      await sendQuestion(section, FIRST_QUESTION);
      const key = attachment.key as string;
      await until(
        async () =>
          (await storedDocument(key))?.conversations[0]?.turns.length === 2,
        "第一问没有落盘",
        { timeoutMs: 15000 },
      );
      const afterFirst = await expectStoredDocument(key);
      const firstConversationId = afterFirst.conversations[0]!.id;
      const firstAnswers = afterFirst.conversations[0]!.turns.filter(
        (turn) => turn.kind === "answer",
      ).map((turn) => (turn as { content: string }).content);

      await clickHeaderPlus(section);
      await until(
        () => questionTexts(section).length === 0,
        "点击加号后对话区没有变成空对话",
        { timeoutMs: 10000 },
      );
      const afterPlus = await listConversations(section);
      expect(afterPlus.ids, "点击加号后对话列表里没有两条对话").to.have.length(
        2,
      );
      expect(afterPlus.ids, "点击加号后旧对话从列表里消失了").to.include(
        firstConversationId,
      );
      expect(
        afterPlus.current,
        "点击加号后当前对话没有切到新对话",
      ).to.not.equal(firstConversationId);
      const plusCreatedId = afterPlus.current;

      await clickHeaderPlus(section);
      typeDraft("/new", textareaOf(section));
      textareaOf(section).dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
      await Zotero.Promise.delay(1200);
      const afterNoOps = await listConversations(section);
      expect(
        afterNoOps.ids,
        "当前已是空对话时又新建了一条空对话",
      ).to.have.length(2);
      expect(
        afterNoOps.current,
        "当前已是空对话时再点加号或按 /new 换了当前对话",
      ).to.equal(plusCreatedId);
      expect(
        questionTexts(section),
        "当前已是空对话时点击加号发出了请求",
      ).to.deep.equal([]);

      await sendQuestion(section, SECOND_QUESTION);
      await until(
        async () => (await storedDocument(key))?.conversations.length === 2,
        "第二问之后对话文件里仍只有一条对话",
        { timeoutMs: 15000 },
      );
      const afterSecond = await expectStoredDocument(key);
      const preserved = afterSecond.conversations.find(
        (entry) => entry.id === firstConversationId,
      )!;
      expect(
        preserved.turns
          .filter((turn) => turn.kind === "answer")
          .map((turn) => (turn as { content: string }).content),
        "新对话里的提问改动了旧对话的回答",
      ).to.deep.equal(firstAnswers);
      const secondConversation = afterSecond.conversations.find(
        (entry) => entry.id === plusCreatedId,
      )!;
      expect(
        secondConversation.turns.filter((turn) => turn.kind === "question"),
        "加号新建的对话里，第二次提问多出了轮次",
      ).to.have.length(1);

      typeDraft("/new", textareaOf(section));
      textareaOf(section).dispatchEvent(
        new win.KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        }),
      );
      await until(
        () => questionTexts(section).length === 0,
        "/new 之后对话区没有变成空对话",
        { timeoutMs: 10000 },
      );
      const afterCommand = await listConversations(section);
      expect(
        afterCommand.ids,
        "/new 之后对话列表里没有三条对话",
      ).to.have.length(3);
      expect(
        afterCommand.ids,
        "/new 之后加号新建的那条对话从列表里消失了",
      ).to.include(plusCreatedId);
      expect(
        afterCommand.current,
        "/new 之后当前对话没有切到新对话",
      ).to.not.equal(plusCreatedId);
      const commandCreatedId = afterCommand.current;

      await sendQuestion(section, THIRD_QUESTION);
      await until(
        async () => (await storedDocument(key))?.conversations.length === 3,
        "/new 之后第三次提问没有落成第三条对话",
        { timeoutMs: 15000 },
      );
      const final = await expectStoredDocument(key);
      const shape = (entry: ConversationDocument["conversations"][number]) => ({
        carryFullText: entry.carryFullText,
        currentProfileId: entry.currentProfileId,
        modelByProfile: entry.modelByProfile,
        turnKinds: entry.turns.map((turn) => turn.kind),
      });
      expect(
        shape(
          final.conversations.find((entry) => entry.id === commandCreatedId)!,
        ),
        "加号与 /new 造出的对话记录形状不一致",
      ).to.deep.equal(
        shape(final.conversations.find((entry) => entry.id === plusCreatedId)!),
      );
    });
  });

  describe("S2-9.1 独立阅读器窗口没有 AI Helper 入口", function () {
    it("openInWindow 打开的阅读器窗口没有 section，划选弹窗里也没有「问 AI」", async function () {
      const panel = await openReaderPanel("独立阅读器对照探针");
      const mainSection = panel.section;
      expect(
        mainSection.querySelector(".zah-sidebar"),
        "主窗口的阅读器面板里没有 AI Helper 侧边栏，下面的对照不成立",
      ).to.exist;

      const mainPopup = await openSelectionPopup(tabReader, "主窗口阅读器");
      expect(
        mainPopup.querySelector(".custom-sections"),
        "主窗口阅读器的选择弹窗没有渲染插件扩展位，划选断言失去前提",
      ).to.exist;
      expect(
        mainPopup.querySelectorAll(".custom-sections .section"),
        "主窗口阅读器的选择弹窗里没有「问 AI」按钮",
      ).to.have.length(1);
      expect(
        mainPopup.textContent,
        "主窗口阅读器弹窗缺少「问 AI」文案",
      ).to.contain("问 AI");

      const windowReader = (await Zotero.Reader.open(attachment.id, undefined, {
        openInWindow: true,
      })) as any;
      expect(windowReader, "openInWindow 没有返回阅读器实例").to.exist;
      await windowReader._initPromise;
      const readerWindow = await waitFor(
        () => windowReader._window ?? null,
        30000,
        "独立阅读器窗口",
      );
      windowReaders.push({ reader: windowReader, window: readerWindow });
      const readerDoc: Document = readerWindow.document;

      // 环境事实 + 插件入口：独立阅读器窗口里没有任何条目面板，也没有 AI Helper 侧边栏。
      expect(
        readerDoc.querySelector("item-details"),
        "独立阅读器窗口出现了条目面板，需要重新确认 section 的注册判据",
      ).to.equal(null);
      expect(
        readerDoc.querySelectorAll("item-pane-custom-section").length,
        "独立阅读器窗口里出现了自定义 section",
      ).to.equal(0);
      expect(
        readerDoc.querySelectorAll(".zah-sidebar").length,
        "独立阅读器窗口里出现了 AI Helper 侧边栏",
      ).to.equal(0);

      const windowPopup = await openSelectionPopup(
        windowReader,
        "独立阅读器窗口",
      );
      expect(
        windowPopup.querySelector(".custom-sections"),
        "独立阅读器窗口的选择弹窗没有渲染插件扩展位，划选断言失去前提",
      ).to.exist;
      expect(
        windowPopup.querySelectorAll(".custom-sections .section").length,
        "独立阅读器窗口的划选弹窗里出现了插件按钮",
      ).to.equal(0);
      expect(
        windowPopup.textContent,
        "独立阅读器窗口的划选弹窗里出现了「问 AI」",
      ).to.not.contain("问 AI");
    });
  });
});
