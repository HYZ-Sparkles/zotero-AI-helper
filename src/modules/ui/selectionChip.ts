import {
  clearDraftSelection,
  draftSelection,
  pageLabelText,
  subscribeDraftSelection,
  type SelectionMaterial,
} from "../context/materials";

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

function tooltipText(material: SelectionMaterial): string {
  const text = material.text.replace(/\s+/g, " ").trim();
  const pages = pageLabelText(material.pageLabels);
  const excerpt =
    text.length > TOOLTIP_CHARS ? `${text.slice(0, TOOLTIP_CHARS)}…` : text;
  return pages ? `${pages} · ${excerpt}` : excerpt;
}

function owningBody(composer: HTMLElement): Element | null {
  return composer.closest("[data-type='body']");
}

/**
 * 草稿选段 chip：一条草稿最多一段选段，新选段替换旧选段，移除后变回通用提问。
 * 草稿归属面板 body，划选入口与输入区因此共用同一条草稿。
 */
export type SelectionChipRow = HTMLElement & {
  dispose: () => void;
};

export function createSelectionChipRow(
  composer: HTMLElement,
): SelectionChipRow {
  const doc = composer.ownerDocument as Document;
  const row = Object.assign(doc.createElement("div"), {
    dispose: () => {},
  });
  row.className = "zah-chips";
  row.hidden = true;

  const body = owningBody(composer);
  if (!body) {
    return row;
  }

  const chip = doc.createElement("div");
  chip.className = "zah-selection-chip";
  const label = doc.createElement("span");
  label.className = "zah-selection-chip-label";
  const remove = doc.createElement("button");
  remove.type = "button";
  remove.className = "zah-selection-chip-remove";
  remove.title = "移除选中文字";
  remove.append(chipIcon(doc, ICON_CLOSE));
  remove.addEventListener("click", () => clearDraftSelection(body));
  chip.append(chipIcon(doc, ICON_SELECT_TEXT), label, remove);
  row.append(chip);

  const render = () => {
    const material = draftSelection(body);
    row.hidden = !material;
    if (!material) {
      return;
    }
    const pages = pageLabelText(material.pageLabels);
    label.textContent = pages ? `选中文字 · ${pages}` : "选中文字";
    chip.title = tooltipText(material);
  };

  const unsubscribe = subscribeDraftSelection(body, () => {
    if (!row.isConnected) {
      unsubscribe();
      return;
    }
    render();
  });
  row.dispose = unsubscribe;
  render();
  return row;
}
