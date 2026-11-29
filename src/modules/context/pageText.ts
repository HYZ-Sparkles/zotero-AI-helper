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
 * 按页提取文本，页码从 1 开始。整篇提取、缓存与去重不属于本模块：
 * 调用方按需把结果作为请求期材料透传。
 */
export async function getPageText(
  pdfDocument: PdfDocumentLike | null | undefined,
  pageLabels: readonly number[],
): Promise<PageTexts> {
  const texts: PageTexts = {};
  if (!pdfDocument) {
    return texts;
  }
  const pages = new Set<number>();
  for (const pageLabel of pageLabels) {
    if (Number.isInteger(pageLabel) && pageLabel >= 1) {
      pages.add(pageLabel);
    }
  }
  for (const pageLabel of [...pages].sort((a, b) => a - b)) {
    try {
      const page = await pdfDocument.getPage(pageLabel);
      const content = await page.getTextContent();
      const text = composePageText((content.items ?? []) as TextItemLike[]);
      if (text) {
        texts[pageLabel] = text;
      }
    } catch {
      // 单页取不到文本时不阻断选段提问，只是该页全文缺失。
      continue;
    }
  }
  return texts;
}
