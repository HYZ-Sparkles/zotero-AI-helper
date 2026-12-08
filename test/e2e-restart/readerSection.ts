// 两阶段重启的两侧共用的阅读器 section 探针：真条目 + 真 PDF 附件 + `Zotero.Reader.open`
// 打开的真阅读器，再从上下文面板里取插件自己挂的那份 section（生产里的唯一入口）。
import { decodeBase64 } from "../e2e/fixtures";
import { setContextPaneCollapsed, until } from "../e2e/harness";

export interface PdfAttachment {
  parentID: number;
  attachmentID: number;
  attachmentKey: string;
  filePath: string;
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
  return {
    reader,
    section: section()!,
    close: () => reader.close(),
  };
}
