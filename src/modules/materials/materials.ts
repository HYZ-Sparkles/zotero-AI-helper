import type {
  QuestionMaterial,
  SelectionMaterial,
} from "../conversation/schema";
import type { PageTexts, Selection } from "../draft/draft";

export type { PageTexts } from "../draft/draft";

/** 官方划选入口 annotation 的最小形状：文本、`pageLabel` 与矩形都在这里。 */
export interface SelectionAnnotation {
  text?: string;
  pageLabel?: string;
  position?: {
    pageIndex?: number;
    nextPageRects?: number[][];
  };
}

/**
 * 所在页取页码（从 1 开始）以对齐按页提取；跨页选中文字的第二页由
 * `nextPageRects` 说明。缺少 position 时才退回 `pageLabel`。
 */
export function annotationPageNumbers(
  annotation: SelectionAnnotation,
): number[] {
  const pageIndex = annotation.position?.pageIndex;
  if (typeof pageIndex === "number") {
    const pages = [pageIndex + 1];
    if (annotation.position?.nextPageRects?.length) {
      pages.push(pageIndex + 2);
    }
    return pages;
  }
  const pageLabel = Number.parseInt(annotation.pageLabel ?? "", 10);
  return Number.isInteger(pageLabel) && pageLabel >= 1 ? [pageLabel] : [];
}

function normalizedPages(pageNumbers: readonly number[]): number[] {
  const pages = new Set<number>();
  for (const pageNumber of pageNumbers) {
    if (Number.isInteger(pageNumber) && pageNumber >= 1) {
      pages.add(pageNumber);
    }
  }
  return [...pages].sort((a, b) => a - b);
}

/** 空白选中文字不构成材料；页码去重排序，页文本只保留所在页。 */
export function createSelectionMaterial(
  text: string,
  pageNumbers: readonly number[],
  pageTexts: PageTexts = {},
): Selection | null {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  const pages = normalizedPages(pageNumbers);
  const keptPageTexts: PageTexts = {};
  for (const pageNumber of pages) {
    const pageText = pageTexts[pageNumber]?.trim();
    if (pageText) {
      keptPageTexts[pageNumber] = pageText;
    }
  }
  return { text: trimmed, pageNumbers: pages, pageTexts: keptPageTexts };
}

/** 选中文字所在页的展示文案：`第 3 页` / `第 3、4 页`。 */
export function pageLabelText(pageNumbers: readonly number[]): string {
  const pages = normalizedPages(pageNumbers);
  return pages.length ? `第 ${pages.join("、")} 页` : "";
}

/** 所在页的页文本块；没有可用页文本时返回空串，不发送空页文本。 */
export function pageTextBlock(
  pageNumbers: readonly number[],
  pageTexts: PageTexts,
): string {
  const blocks: string[] = [];
  for (const pageNumber of normalizedPages(pageNumbers)) {
    const pageText = pageTexts[pageNumber]?.trim();
    if (pageText) {
      blocks.push(`第 ${pageNumber} 页全文：\n${pageText}`);
    }
  }
  return blocks.join("\n\n");
}

export function selectionMaterial(material: Selection): SelectionMaterial {
  return { text: material.text, pageNumbers: [...material.pageNumbers] };
}

/** 提问材料只固定选中文字与页码；页文本是请求期的派生材料，不随提问存档。 */
export function selectionQuestionMaterial(
  material: Selection,
  carryFullText: boolean,
): QuestionMaterial {
  return {
    selection: selectionMaterial(material),
    imageHashes: [],
    carryFullText,
  };
}
