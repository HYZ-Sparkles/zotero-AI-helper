// S2-1.3 / S2-4.1 / S2-4.2：真实阅读器的携带全文。真条目 + 真 PDF 附件 +
// `Zotero.Reader.open` 打开的真实阅读器，提取经生产里的 pdfDocument 入口走真 pdf.js；
// 回答由 node 侧假服务按正文里的标记句分派，页面提取次数以真实 `getPage` 调用计数为准。
import type { ConversationDocument } from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  loadConversationDocument,
} from "../../src/modules/conversation/store";
import { extractReaderFullText } from "../../src/modules/materials/fullTextCache";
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
  DEFAULT_ANSWER_TEXT,
  MARKER_ANSWERS,
} from "../../scripts/answerServerFixtures.mjs";
import { ANSWER_SERVER_PORT } from "../../scripts/answerServerPort.mjs";
import { setContextPaneCollapsed, until } from "./harness";

/** 只写在正文里的标记句：提问里没有它，回答命中它只能是请求带上了全文。 */
const MARKER = "ZAH fulltext marker sentence";

/** 一页正文，正文就是标记句。 */
const TEXT_PDF_BASE64 =
  "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAzMDAgMjAwXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA1OSA+PgpzdHJlYW0KQlQgL0YxIDE0IFRmIDIwIDE1MCBUZCAoWkFIIGZ1bGx0ZXh0IG1hcmtlciBzZW50ZW5jZSkgVGogRVQKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9UeXBlIC9Gb250IC9TdWJ0eXBlIC9UeXBlMSAvQmFzZUZvbnQgL0hlbHZldGljYSA+PgplbmRvYmoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDExNSAwMDAwMCBuIAowMDAwMDAwMjQxIDAwMDAwIG4gCjAwMDAwMDAzNTAgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA2IC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgo0MjAKJSVFT0YK";

/** 一页纯图片，没有任何文本对象。 */
const IMAGE_PDF_BASE64 =
  "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAyMDAgMjAwXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvWE9iamVjdCA8PCAvSW0xIDUgMCBSID4+ID4+ID4+CmVuZG9iago0IDAgb2JqCjw8IC9MZW5ndGggMzIgPj4Kc3RyZWFtCnEgMTAwIDAgMCAxMDAgNTAgNTAgY20gL0ltMSBEbyBRCmVuZHN0cmVhbQplbmRvYmoKNSAwIG9iago8PCAvVHlwZSAvWE9iamVjdCAvU3VidHlwZSAvSW1hZ2UgL1dpZHRoIDEgL0hlaWdodCAxIC9Db2xvclNwYWNlIC9EZXZpY2VHcmF5IC9CaXRzUGVyQ29tcG9uZW50IDggL0xlbmd0aCAxID4+CnN0cmVhbQqACmVuZHN0cmVhbQplbmRvYmoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDExNSAwMDAwMCBuIAowMDAwMDAwMjQ1IDAwMDAwIG4gCjAwMDAwMDAzMjcgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA2IC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgo0NzEKJSVFT0YK";

const ANSWER_BASE_URL = `http://127.0.0.1:${ANSWER_SERVER_PORT}/v1`;
const QUESTION = "这篇文献的结论是什么？";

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

describe("真实阅读器的携带全文（S2-1.3 / S2-4.1 / S2-4.2）", function () {
  this.timeout(120000);

  let win: any;
  let reader: any = null;
  let parent: any = null;
  let attachment: any = null;
  let filePath = "";
  let section: HTMLElement | null = null;
  let originalProfiles: ProfilesDocument;
  let originalLastProfileId: string;

  before(async function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    originalProfiles = await readProfiles();
    originalLastProfileId = readLastProfileId();

    const profile = createProfile({
      name: "真实阅读器全文",
      baseURL: ANSWER_BASE_URL,
      keyCipher: "e2e-fulltext-reader",
    });
    const model = createModel({
      modelName: "e2e-fulltext",
      displayName: "E2E Fulltext",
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
    reader?.close();
    reader = null;
    section = null;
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

  /** 建真条目链并打开真阅读器，返回上下文面板里插件自己挂的那份 section。 */
  async function openReaderPanel(base64: string): Promise<HTMLElement> {
    parent = new Zotero.Item("journalArticle");
    parent.libraryID = Zotero.Libraries.userLibraryID;
    parent.setField("title", "真实阅读器全文探针");
    parent.setField("abstractNote", "摘要里没有标记句。");
    await parent.saveTx();

    filePath = PathUtils.join(
      (PathUtils as any).tempDir,
      `zah-fulltext-reader-${Date.now()}.pdf`,
    );
    await IOUtils.write(filePath, decodeBase64(win, base64));
    attachment = await Zotero.Attachments.linkFromFile({
      file: filePath,
      parentItemID: parent.id,
      title: "fulltext-reader.pdf",
      contentType: "application/pdf",
    });

    reader = await Zotero.Reader.open(attachment.id);
    await reader._initPromise;
    await setContextPaneCollapsed(win, false);
    const itemDetails = await waitFor(
      () =>
        win.document.querySelector(
          `item-details[data-tab-id="${reader.tabID}"]`,
        ) as HTMLElement | null,
      20000,
      "上下文面板 item-details",
    );
    section = await waitFor(
      () =>
        itemDetails.querySelector(
          'item-pane-custom-section[data-pane$="aisidebar"]',
        ) as HTMLElement | null,
      20000,
      "AI Helper section",
    );
    await waitFor(
      () => section?.querySelector(".zah-fulltext-toggle"),
      20000,
      "携带全文开关",
    );
    return section;
  }

  /** 真实 pdf.js 的内层 `pdfDocument`；同时是「阅读器已就绪」这条前提。 */
  function pdfDocument(): any {
    return (
      reader?._internalReader?._primaryView?._iframeWindow?.PDFViewerApplication
        ?.pdfDocument ?? null
    );
  }

  async function waitForPdfJs(): Promise<any> {
    const document = await waitFor(
      pdfDocument,
      20000,
      "阅读器的 pdf.js 没有就绪：`_primaryView._iframeWindow.PDFViewerApplication.pdfDocument` 取不到",
    );
    expect(
      document.numPages,
      "前提不成立：阅读器里的 PDF 页数为 0",
    ).to.be.above(0);
    return document;
  }

  function toggle(): HTMLButtonElement {
    const found = section!.querySelector<HTMLButtonElement>(
      ".zah-fulltext-toggle",
    );
    expect(found, "输入区缺少携带全文开关").to.exist;
    return found!;
  }

  function noticeText(): string {
    const notice = section!.querySelector<HTMLElement>(".zah-notice");
    return notice && !notice.hidden ? (notice.textContent ?? "") : "";
  }

  function answers(): string[] {
    const texts: string[] = [];
    const nodes = section!.querySelectorAll(".zah-answer-body");
    nodes.forEach((node: Element) => {
      texts.push((node.textContent ?? "").trim());
    });
    return texts;
  }

  function send(text: string): void {
    const textarea =
      section!.querySelector<HTMLTextAreaElement>(".zah-textarea");
    expect(textarea, "输入区缺少 textarea").to.exist;
    textarea!.value = text;
    textarea!.dispatchEvent(new win.Event("input", { bubbles: true }));
    const button = section!.querySelector<HTMLButtonElement>(".zah-send");
    expect(button, "输入区缺少发送按钮").to.exist;
    button!.click();
  }

  async function conversationFile(): Promise<ConversationDocument> {
    await until(
      async () =>
        (await loadConversationDocument(attachment.key)).status === "loaded",
      "对话没有落盘",
      { timeoutMs: 10000 },
    );
    const loaded = await loadConversationDocument(attachment.key);
    return loaded.document as ConversationDocument;
  }

  it("S2-1.3 打开携带全文后提问，回答来自只有正文里才有的标记句", async function () {
    await openReaderPanel(TEXT_PDF_BASE64);
    await waitForPdfJs();

    // 生产里唯一的全文提取入口在真实阅读器上真能取到正文。
    const material = await extractReaderFullText(win);
    expect(material, "真实阅读器上取不到全文").to.exist;
    expect(material?.text, "提取出的全文里没有正文的标记句").to.contain(MARKER);
    expect(material?.text, "提取出的全文没有页边界").to.contain("第 1 页");

    toggle().click();
    await until(
      () => toggle().getAttribute("aria-checked") === "true",
      "打开携带全文失败：开关没有变成打开",
      {
        timeoutMs: 20000,
      },
    );
    expect(noticeText(), "打开携带全文时弹了提示").to.equal("");

    send(QUESTION);
    await until(
      () => answers()[0] === MARKER_ANSWERS[MARKER],
      `回答不是正文标记句对应的那一句：${JSON.stringify(answers())}`,
      { timeoutMs: 20000 },
    );

    const document = await conversationFile();
    const conversation = document.conversations[0];
    expect(conversation.carryFullText, "对话没有记下携带全文").to.equal(true);
    const fullTexts = Object.values(document.fullTexts ?? {});
    expect(fullTexts.length, "全文没有落盘").to.equal(1);
    expect(fullTexts[0].text, "落盘的全文里没有标记句").to.contain(MARKER);
    const question = conversation.turns.find(
      (turn) => turn.kind === "question",
    );
    expect(
      question?.kind === "question" && question.material.fullTextHash,
      "这一轮提问没有记下全文 hash",
    ).to.equal(fullTexts[0].hash);
  });

  it("S2-4.1 首次提取后缓存：后续提问不再提取页文本", async function () {
    await openReaderPanel(TEXT_PDF_BASE64);
    const document = await waitForPdfJs();
    const pages = document.numPages as number;

    // 页文本提取次数：`getPage` 不是提取路径独有的——pdf.js 自己渲染、Zotero 的缩略图初始化
    // （`PDFThumbnails._init` 在首页渲染后取第 1 页）都会调它，且时机跨过了断言窗口。
    // 接着向页对象要文本的只有提取路径：pdf.js 的文本层走 `streamTextContent`。
    // pdf.js 按页缓存同一个页对象，所以先取到每一页、包住它的取文本即可。
    let extractions = 0;
    for (let pageNumber = 1; pageNumber <= pages; pageNumber += 1) {
      const page: any = await document.getPage(pageNumber);
      const raw = page?.wrappedJSObject ?? page;
      const originalTextContent = raw.getTextContent;
      // 提取路径按无参形式取文本；跨 compartment 的数组参数会被拒绝访问，所以不转发参数。
      raw.getTextContent = function (this: any) {
        extractions += 1;
        return originalTextContent.call(this);
      };
    }

    toggle().click();
    await until(
      () => toggle().getAttribute("aria-checked") === "true",
      "打开携带全文失败：开关没有变成打开",
      { timeoutMs: 20000 },
    );
    expect(extractions, "打开携带全文时没有逐页提取页文本").to.equal(pages);

    send(QUESTION);
    await until(
      () => answers().length === 1 && answers()[0] !== "",
      "第一次提问没有上屏",
      {
        timeoutMs: 20000,
      },
    );
    expect(extractions, "第一次提问又提取了一遍页文本").to.equal(pages);

    send(QUESTION);
    await until(
      () => answers().length === 2 && answers()[1] !== "",
      "第二次提问没有上屏",
      {
        timeoutMs: 20000,
      },
    );
    expect(extractions, "第二次提问又提取了一遍页文本").to.equal(pages);
  });

  it("S2-4.2 纯图片页 PDF 提取为空，开关打不开，请求体不带全文", async function () {
    await openReaderPanel(IMAGE_PDF_BASE64);
    await waitForPdfJs();

    // 夹具前提：这份 PDF 真的没有文本层。
    expect(
      await extractReaderFullText(win),
      "纯图片页 PDF 竟然提取出了文本，夹具前提不成立",
    ).to.equal(null);

    toggle().click();
    await until(() => noticeText() !== "", "扫描版提示没有出现", {
      timeoutMs: 20000,
    });
    expect(noticeText(), "提示不是扫描版那一条").to.contain("扫描版");
    expect(toggle().getAttribute("aria-checked"), "开关被打开了").to.equal(
      "false",
    );

    send(QUESTION);
    await until(
      () => answers()[0] === DEFAULT_ANSWER_TEXT,
      "回答不是默认那一句",
      {
        timeoutMs: 20000,
      },
    );

    const document = await conversationFile();
    const conversation = document.conversations[0];
    expect(conversation.carryFullText, "对话记下了携带全文").to.equal(false);
    expect(document.fullTexts, "对话里存了全文").to.equal(undefined);
    const question = conversation.turns.find(
      (turn) => turn.kind === "question",
    );
    expect(
      question?.kind === "question" && question.material.carryFullText,
      "这一轮提问带上了全文",
    ).to.equal(false);
  });
});
