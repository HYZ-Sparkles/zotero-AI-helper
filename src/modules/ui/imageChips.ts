import { createIcon } from "./icons";
import type { ImageChip } from "./state";

/** 先前的图片在当前模型下发不出去时的一行提示；全部可发送时返回 null。 */
export function unsentHint(chips: ImageChip[]): string | null {
  const unsent = chips.filter((chip) => !chip.sent).length;
  if (!unsent) {
    return null;
  }
  return `当前模型不支持图片，${unsent} 张图片未发送`;
}

export interface ImageChipsOptions {
  thumbnail(hash: string): Promise<string | null>;
  /** 只有输入草稿可以删；对话区里先前的图片不传本回调。 */
  onRemove?(hash: string): void;
}

/**
 * 图片 chip 行 = f(chips)：缩略图 40px 方形，非多模态模型下的图片加
 * 「未发送」遮罩。输入区与对话区的材料条共用，缩略图按 hash 缓存成 data URL。
 */
export function createImageChips(
  root: HTMLElement,
  options: ImageChipsOptions,
): (chips: ImageChip[]) => void {
  const doc = root.ownerDocument as Document;
  root.classList.add("zah-image-strip");

  const chipsRow = doc.createElement("div");
  chipsRow.className = "zah-image-chips";
  const hint = doc.createElement("div");
  hint.className = "zah-image-hint";
  hint.hidden = true;
  root.replaceChildren(chipsRow, hint);

  const nodes = new Map<string, HTMLElement>();
  const thumbnails = new Map<string, string>();

  const setThumbnail = async (
    hash: string,
    image: HTMLImageElement,
  ): Promise<void> => {
    const cached = thumbnails.get(hash);
    if (cached) {
      image.src = cached;
      return;
    }
    const url = await options.thumbnail(hash);
    if (!url) {
      return;
    }
    thumbnails.set(hash, url);
    image.src = url;
  };

  const createChip = (hash: string): HTMLElement => {
    const chip = doc.createElement("div");
    chip.className = "zah-image-chip";
    chip.dataset.hash = hash;
    const image = doc.createElement("img");
    image.className = "zah-image-thumb";
    image.alt = "";
    chip.append(image);
    const mask = doc.createElement("div");
    mask.className = "zah-image-mask";
    mask.textContent = "未发送";
    mask.hidden = true;
    chip.append(mask);
    if (options.onRemove) {
      const remove = doc.createElement("button");
      remove.type = "button";
      remove.className = "zah-image-remove";
      remove.title = "移除图片";
      remove.append(createIcon(doc, "x"));
      remove.addEventListener("click", () => options.onRemove?.(hash));
      chip.append(remove);
    }
    void setThumbnail(hash, image);
    return chip;
  };

  return (chips: ImageChip[]) => {
    const keep = new Set(chips.map((chip) => chip.hash));
    for (const [hash, node] of nodes) {
      if (!keep.has(hash)) {
        node.remove();
        nodes.delete(hash);
      }
    }

    chips.forEach((chip, index) => {
      let node = nodes.get(chip.hash);
      if (!node) {
        node = createChip(chip.hash);
        nodes.set(chip.hash, node);
      }
      node.classList.toggle("zah-image-unsent", !chip.sent);
      const mask = node.querySelector<HTMLElement>(".zah-image-mask");
      if (mask) {
        mask.hidden = chip.sent;
      }
      const expected = chipsRow.children[index] ?? null;
      if (node !== expected) {
        chipsRow.insertBefore(node, expected);
      }
    });

    const text = unsentHint(chips);
    hint.hidden = text === null;
    hint.textContent = text ?? "";
    root.hidden = chips.length === 0;
  };
}
