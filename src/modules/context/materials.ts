import type { QuestionContext, SelectionContext } from "../conversation/schema";
import type { PageTexts, Selection } from "../draft/draft";

export type { PageTexts } from "../draft/draft";

/** 官方划选弹窗 annotation 的最小形状：文本、页标签与矩形都在这里。 */
export interface SelectionAnnotation {
  text?: string;
  pageLabel?: string;
  position?: {
    pageIndex?: number;
    nextPageRects?: number[][];
  };
}

/**
 * 涉及页取物理页序（从 1 开始）以对齐按页提取；跨页选段的第二页由
 * `nextPageRects` 说明。缺少 position 时才退回页标签。
 */
export function annotationPageLabels(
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

function normalizedPages(pageLabels: readonly number[]): number[] {
  const pages = new Set<number>();
  for (const pageLabel of pageLabels) {
    if (Number.isInteger(pageLabel) && pageLabel >= 1) {
      pages.add(pageLabel);
    }
  }
  return [...pages].sort((a, b) => a - b);
}

/** 空白选段不构成材料；页码去重排序，页文本只保留涉及页。 */
export function createSelectionMaterial(
  text: string,
  pageLabels: readonly number[],
  pageTexts: PageTexts = {},
): Selection | null {
  const trimmed = text.trim();
  if (!trimmed) {
    return null;
  }
  const pages = normalizedPages(pageLabels);
  const keptPageTexts: PageTexts = {};
  for (const pageLabel of pages) {
    const pageText = pageTexts[pageLabel]?.trim();
    if (pageText) {
      keptPageTexts[pageLabel] = pageText;
    }
  }
  return { text: trimmed, pageLabels: pages, pageTexts: keptPageTexts };
}

/** 选段所在页的展示文案：`第 3 页` / `第 3、4 页`。 */
export function pageLabelText(pageLabels: readonly number[]): string {
  const pages = normalizedPages(pageLabels);
  return pages.length ? `第 ${pages.join("、")} 页` : "";
}

/** 涉及页全文块；没有可用页文本时返回空串，不发送空全文。 */
export function pageTextBlock(
  pageLabels: readonly number[],
  pageTexts: PageTexts,
): string {
  const blocks: string[] = [];
  for (const pageLabel of normalizedPages(pageLabels)) {
    const pageText = pageTexts[pageLabel]?.trim();
    if (pageText) {
      blocks.push(`第 ${pageLabel} 页全文：\n${pageText}`);
    }
  }
  return blocks.join("\n\n");
}

export function selectionContext(material: Selection): SelectionContext {
  return { text: material.text, pageLabels: [...material.pageLabels] };
}

/** 提问上下文只固定选段与页码；页文本是请求期的派生材料，不随提问存档。 */
export function selectionQuestionContext(
  material: Selection,
  carryFullText: boolean,
): QuestionContext {
  return {
    selection: selectionContext(material),
    imageHashes: [],
    carryFullText,
  };
}
