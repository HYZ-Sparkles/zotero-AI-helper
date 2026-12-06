import type { PageTexts } from "./materials";

interface TextItemLike {
  str?: string;
  hasEOL?: boolean;
}

interface PdfTextPageLike {
  getTextContent(): Promise<{ items?: unknown[] }>;
}

/** Reader 内层 `PDFViewerApplication.pdfDocument` 的最小接口。 */
export interface PdfDocumentLike {
  numPages?: number;
  getPage(pageNumber: number): Promise<PdfTextPageLike>;
}

/** 组合一页的文本项：`hasEOL` 落成换行，页内没有换行标记时保持连续。 */
export function composePageText(items: readonly TextItemLike[]): string {
  let text = "";
  for (const item of items) {
    if (typeof item.str !== "string") {
      continue;
    }
    text += item.str;
    if (item.hasEOL) {
      text += "\n";
    }
  }
  return text.trim();
}

/**
 * 按页提取文本，页码从 1 开始。全文提取、缓存与去重不属于本模块：
 * 调用方按需把结果作为请求期材料透传。
 */
export async function getPageText(
  pdfDocument: PdfDocumentLike | null | undefined,
  pageNumbers: readonly number[],
): Promise<PageTexts> {
  const texts: PageTexts = {};
  if (!pdfDocument) {
    return texts;
  }
  const pages = new Set<number>();
  for (const pageNumber of pageNumbers) {
    if (Number.isInteger(pageNumber) && pageNumber >= 1) {
      pages.add(pageNumber);
    }
  }
  for (const pageNumber of [...pages].sort((a, b) => a - b)) {
    try {
      const page = await pdfDocument.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = composePageText((content.items ?? []) as TextItemLike[]);
      if (text) {
        texts[pageNumber] = text;
      }
    } catch {
      // 单页取不到文本时不阻断选中文字提问，只是该页页文本缺失。
      continue;
    }
  }
  return texts;
}
