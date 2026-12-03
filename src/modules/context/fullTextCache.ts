import type {
  Conversation,
  ConversationDocument,
  FullTextEntry,
} from "../conversation/schema";
import { getPageText, type PdfDocumentLike } from "./pageText";
import type { PageTexts } from "./materials";

/** 一篇 PDF 的整篇文本与其内容 hash。 */
export interface FullTextMaterial {
  hash: string;
  text: string;
}

/**
 * 整篇文本按页拼接，页边界写成 `第 N 页`；没有可用文本时为 `""`，
 * 由调用方拒绝打开携带全文。
 */
export function composeFullText(pageTexts: PageTexts): string {
  return Object.keys(pageTexts)
    .map((page) => Number(page))
    .sort((left, right) => left - right)
    .map((page) => `第 ${page} 页\n${pageTexts[page]}`)
    .join("\n\n");
}

function toHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

/** 内容 hash：全文以文本形式存进对话文档，因此不能借落盘文件算 digest。 */
async function contentHash(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return toHex(new Uint8Array(digest)).slice(0, 32);
}

/** 按页提取整篇文本；扫描版或没有文本层时返回 null。 */
export async function extractFullText(
  pdfDocument: PdfDocumentLike | null | undefined,
): Promise<FullTextMaterial | null> {
  const numPages = pdfDocument?.numPages ?? 0;
  if (!pdfDocument || !Number.isInteger(numPages) || numPages < 1) {
    return null;
  }
  const pageLabels = Array.from({ length: numPages }, (_, index) => index + 1);
  const text = composeFullText(await getPageText(pdfDocument, pageLabels));
  if (!text) {
    return null;
  }
  return { hash: await contentHash(text), text };
}

interface ReaderTabHost {
  Zotero_Tabs?: { selectedID?: string; selectedType?: string };
}

interface PdfViewerWindow {
  PDFViewerApplication?: { pdfDocument?: PdfDocumentLike };
}

/**
 * 主窗口当前 Reader tab 的内层 `pdfDocument`；不在 Reader tab 或 Reader 尚未就绪时为 null。
 */
export function readerPdfDocument(win: Window | null): PdfDocumentLike | null {
  const tabs = (win as unknown as ReaderTabHost | null)?.Zotero_Tabs;
  if (!tabs?.selectedID || tabs.selectedType !== "reader") {
    return null;
  }
  const reader = Zotero.Reader.getByTabID(tabs.selectedID);
  return (
    (reader?._iframeWindow as PdfViewerWindow | undefined)?.PDFViewerApplication
      ?.pdfDocument ?? null
  );
}

/**
 * 从主窗口当前 Reader tab 取内层 `pdfDocument` 后整篇提取；不在 Reader tab 或
 * Reader 尚未就绪时返回 null。
 */
export async function extractReaderFullText(
  win: Window | null,
): Promise<FullTextMaterial | null> {
  return extractFullText(readerPdfDocument(win));
}

/** 按内容 hash 去重：同一份全文只存一条，重复提取不会产生第二份。 */
export function cacheFullText(
  document: ConversationDocument,
  material: FullTextMaterial,
): ConversationDocument {
  const fullTexts = { ...(document.fullTexts ?? {}) };
  fullTexts[material.hash] = fullTexts[material.hash] ?? {
    hash: material.hash,
    text: material.text,
    referenceCount: 0,
  };
  return { ...document, fullTexts };
}

/** 每次实际携带全文的提问记一次引用。 */
export function registerFullTextReference(
  document: ConversationDocument,
  hash: string,
): ConversationDocument {
  const entry = document.fullTexts?.[hash];
  if (!entry) {
    return document;
  }
  return {
    ...document,
    fullTexts: {
      ...document.fullTexts,
      [hash]: { ...entry, referenceCount: entry.referenceCount + 1 },
    },
  };
}

/** 彻底删除相关对话时按出现次数减引用；归零的条目直接从文档移除。 */
export function releaseFullTextReferences(
  document: ConversationDocument,
  hashes: readonly string[],
): ConversationDocument {
  const fullTexts = { ...(document.fullTexts ?? {}) };
  for (const hash of hashes) {
    const entry = fullTexts[hash];
    if (!entry) {
      continue;
    }
    if (entry.referenceCount > 1) {
      fullTexts[hash] = { ...entry, referenceCount: entry.referenceCount - 1 };
    } else {
      delete fullTexts[hash];
    }
  }
  return { ...document, fullTexts };
}

function materialOf(entry: FullTextEntry | undefined): FullTextMaterial | null {
  return entry ? { hash: entry.hash, text: entry.text } : null;
}

/** 取用顺序与「一份附件只有一版全文」见 docs/adr/0001-mvp-implementation-decisions.md。 */
export function conversationFullText(
  document: ConversationDocument,
  conversation: Conversation,
): FullTextMaterial | null {
  const fullTexts = document.fullTexts ?? {};
  const recorded = [...conversation.turns]
    .reverse()
    .find((turn) => turn.kind === "question" && turn.context.fullTextHash);
  if (recorded?.kind === "question" && recorded.context.fullTextHash) {
    return materialOf(fullTexts[recorded.context.fullTextHash]);
  }
  const entries = Object.values(fullTexts);
  return entries.length === 1 ? materialOf(entries[0]) : null;
}
