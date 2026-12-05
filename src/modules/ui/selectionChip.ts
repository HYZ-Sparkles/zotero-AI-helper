import { pageLabelText } from "../materials/materials";
import type { Selection } from "../draft/draft";

const ICON_SELECT_TEXT = ["M9 4h6", "M12 4v16", "M9 20h6"];
const ICON_CLOSE = ["m6 6 12 12", "M18 6 6 18"];
const TOOLTIP_CHARS = 40;

function chipIcon(doc: Document, paths: readonly string[]): Element {
  const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = doc.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

function tooltipText(selection: Selection): string {
  const text = selection.text.replace(/\s+/g, " ").trim();
  const pages = pageLabelText(selection.pageNumbers);
  const excerpt =
    text.length > TOOLTIP_CHARS ? `${text.slice(0, TOOLTIP_CHARS)}…` : text;
  return pages ? `${pages} · ${excerpt}` : excerpt;
}

export interface SelectionChipHandlers {
  /** 移除输入草稿里的选中文字，输入草稿变回通用提问。 */
  onRemoveSelection(): void;
}

/** 输入草稿选中文字 chip 行 = f(selection)：最多一段选中文字，没有时整行隐藏。 */
export type SelectionChipRow = HTMLElement & {
  render(selection: Selection | null): void;
};

export function createSelectionChipRow(
  composer: HTMLElement,
  handlers: SelectionChipHandlers,
): SelectionChipRow {
  const doc = composer.ownerDocument as Document;
  const row = doc.createElement("div");
  row.className = "zah-chips";
  row.hidden = true;

  const chip = doc.createElement("div");
  chip.className = "zah-selection-chip";
  const label = doc.createElement("span");
  label.className = "zah-selection-chip-label";
  const remove = doc.createElement("button");
  remove.type = "button";
  remove.className = "zah-selection-chip-remove";
  remove.title = "移除选中文字";
  remove.append(chipIcon(doc, ICON_CLOSE));
  remove.addEventListener("click", () => handlers.onRemoveSelection());
  chip.append(chipIcon(doc, ICON_SELECT_TEXT), label, remove);
  row.append(chip);

  return Object.assign(row, {
    render(selection: Selection | null): void {
      row.hidden = !selection;
      if (!selection) {
        return;
      }
      const pages = pageLabelText(selection.pageNumbers);
      label.textContent = pages ? `选中文字 · ${pages}` : "选中文字";
      chip.title = tooltipText(selection);
    },
  });
}
