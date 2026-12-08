// 两阶段重启的两侧共用的阅读器 section 探针：真条目 + 真 PDF 附件 + `Zotero.Reader.open`
// 打开的真阅读器，再从上下文面板里取插件自己挂的那份 section（生产里的唯一入口）。
import { setContextPaneCollapsed, until } from "../zotero/harness";

/** 正文就是标记句：全文提取后它进 system，假服务据此分派回答。 */
export const TEXT_PDF_BASE64 =
  "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAzMDAgMjAwXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA1OSA+PgpzdHJlYW0KQlQgL0YxIDE0IFRmIDIwIDE1MCBUZCAoWkFIIGZ1bGx0ZXh0IG1hcmtlciBzZW50ZW5jZSkgVGogRVQKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9UeXBlIC9Gb250IC9TdWJ0eXBlIC9UeXBlMSAvQmFzZUZvbnQgL0hlbHZldGljYSA+PgplbmRvYmoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDExNSAwMDAwMCBuIAowMDAwMDAwMjQxIDAwMDAwIG4gCjAwMDAwMDAzNTAgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA2IC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgo0MjAKJSVFT0YK";

/** 第二个 PDF 附件：只用来断言「另一个 PDF 附件看不到这段对话」，正文内容无关。 */
export const PLAIN_PDF_BASE64 =
  "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAzMDAgMjAwXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA0OSA+PgpzdHJlYW0KQlQgL0YxIDE4IFRmIDMwIDEwMCBUZCAoWkFIIHJlcHJvIHBhZ2Ugb25lKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iagp4cmVmCjAgNgowMDAwMDAwMDAwIDY1NTM1IGYgCjAwMDAwMDAwMDkgMDAwMDAgbiAKMDAwMDAwMDA1OCAwMDAwMCBuIAowMDAwMDAwMTE1IDAwMDAwIG4gCjAwMDAwMDAyNDEgMDAwMDAgbiAKMDAwMDAwMDM0MCAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDYgL1Jvb3QgMSAwIFIgPj4Kc3RhcnR4cmVmCjQxMAolJUVPRgo=";

export interface PdfAttachment {
  parentID: number;
  attachmentID: number;
  attachmentKey: string;
  filePath: string;
}

function decodeBase64(win: any, base64: string): Uint8Array {
  const binary = win.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

/** 真条目链：父条目 + 磁盘上的真 PDF 文件 + 链接 PDF 附件。跨阶段要留下，所以不清理。 */
export async function createPdfAttachment(
  win: any,
  options: { title: string; base64: string },
): Promise<PdfAttachment> {
  const parent = new Zotero.Item("journalArticle");
  parent.libraryID = Zotero.Libraries.userLibraryID;
  parent.setField("title", options.title);
  parent.setField("abstractNote", "摘要里没有标记句。");
  await parent.saveTx();

  const filePath = PathUtils.join(
    (PathUtils as any).tempDir,
    `zah-restart-${Date.now()}-${Math.random().toString(36).slice(2)}.pdf`,
  );
  await IOUtils.write(filePath, decodeBase64(win, options.base64));
  const attachment = await Zotero.Attachments.linkFromFile({
    file: filePath,
    parentItemID: parent.id,
    title: `${options.title}.pdf`,
    contentType: "application/pdf",
  });
  return {
    parentID: parent.id,
    attachmentID: attachment.id,
    attachmentKey: attachment.key,
    filePath,
  };
}

export interface ReaderSectionProbe {
  reader: any;
  section: HTMLElement;
  /** 真实 pdf.js 的内层 `pdfDocument`；携带全文开关要它才能提取。 */
  pdfDocument(): any;
  close(): void;
}

export async function openReaderSection(
  win: any,
  attachmentID: number,
): Promise<ReaderSectionProbe> {
  const reader: any = await Zotero.Reader.open(attachmentID);
  await reader._initPromise;
  await setContextPaneCollapsed(win, false);
  const itemDetails = () =>
    win.document.querySelector(
      `item-details[data-tab-id="${reader.tabID}"]`,
    ) as HTMLElement | null;
  await until(() => itemDetails() !== null, "上下文面板 item-details", {
    timeoutMs: 20000,
  });
  const section = () =>
    itemDetails()?.querySelector<HTMLElement>(
      'item-pane-custom-section[data-pane$="aisidebar"]',
    ) ?? null;
  await until(() => section() !== null, "AI Helper section", {
    timeoutMs: 20000,
  });
  await until(
    () => section()?.querySelector(".zah-fulltext-toggle") != null,
    "输入区（携带全文开关）",
    { timeoutMs: 20000 },
  );
  const pdfDocument = () =>
    reader?._internalReader?._primaryView?._iframeWindow?.PDFViewerApplication
      ?.pdfDocument ?? null;
  return {
    reader,
    section: section()!,
    pdfDocument,
    close: () => reader.close(),
  };
}

export async function waitForPdfJs(probe: ReaderSectionProbe): Promise<any> {
  await until(() => probe.pdfDocument() !== null, "阅读器的 pdf.js 就绪", {
    timeoutMs: 20000,
  });
  return probe.pdfDocument();
}
