import { createSelectionMaterial } from "../materials/materials";
import type { ImageEntry } from "../conversation/schema";
import type { RetryDraft } from "../pipeline/priorTurns";

/** 所在页的提取文本，键为从 1 开始的页码。 */
export type PageTexts = Record<number, string>;

/** 输入草稿里的一段选中文字：原文、所在页与这些页的提取文本。 */
export interface Selection {
  text: string;
  pageNumbers: number[];
  pageTexts: PageTexts;
}

/** 侧边栏输入区里尚未发出的提问：文本、至多一段选中文字与若干图片。 */
export interface Draft {
  text: string;
  selection: Selection | null;
  images: ImageEntry[];
}

export function emptyDraft(): Draft {
  return { text: "", selection: null, images: [] };
}

export function withText(draft: Draft, text: string): Draft {
  return { ...draft, text };
}

/** 一条输入草稿最多一段选中文字，新的替换旧的。 */
export function withSelection(
  draft: Draft,
  selection: Selection | null,
): Draft {
  return { ...draft, selection };
}

/** 按 hash 去重追加图片，重复的保留先到的条目。 */
export function addImages(draft: Draft, entries: readonly ImageEntry[]): Draft {
  const known = new Set(draft.images.map((entry) => entry.hash));
  const added: ImageEntry[] = [];
  for (const entry of entries) {
    if (known.has(entry.hash)) {
      continue;
    }
    known.add(entry.hash);
    added.push(entry);
  }
  return added.length
    ? { ...draft, images: [...draft.images, ...added] }
    : draft;
}

export function removeImage(draft: Draft, hash: string): Draft {
  return {
    ...draft,
    images: draft.images.filter((entry) => entry.hash !== hash),
  };
}

/** `/retry` 回填：撤回的提问文本、选中文字与图片还原成输入草稿，选中文字带上所在页的页文本。 */
export function fromRetracted(
  retracted: RetryDraft,
  images: readonly ImageEntry[],
  pageTexts: PageTexts,
): Draft {
  const selection = retracted.selection
    ? createSelectionMaterial(
        retracted.selection.text,
        retracted.selection.pageNumbers,
        pageTexts,
      )
    : null;
  return { text: retracted.text, selection, images: [...images] };
}
