import type { ProfilesDocument } from "../profiles/schema";
import { modelsOf } from "../profiles/schema";

export const MODEL_MENU_EMPTY_LABEL = "尚未配置模型 · 打开偏好设置";

export interface ModelMenuEntry {
  profileId: string;
  modelId: string;
  /** 显示名优先，缺省回落到接口模型名。 */
  label: string;
  current: boolean;
}

export interface ModelMenuGroup {
  profileId: string;
  profileName: string;
  models: ModelMenuEntry[];
}

export interface ModelMenuCurrent {
  profileId?: string;
  modelId?: string;
}

export interface ModelMenuSelection {
  profileId: string;
  modelId: string;
}

/** 按配置分组；没有任何模型时返回空数组，由菜单显示偏好设置引导。 */
export function modelMenuGroups(
  document: ProfilesDocument,
  current: ModelMenuCurrent,
): ModelMenuGroup[] {
  const groups: ModelMenuGroup[] = [];
  for (const profile of document.profiles) {
    const models = modelsOf(document, profile.id);
    if (!models.length) {
      continue;
    }
    groups.push({
      profileId: profile.id,
      profileName: profile.name,
      models: models.map((model) => ({
        profileId: profile.id,
        modelId: model.id,
        label: model.displayName || model.modelName,
        current:
          profile.id === current.profileId && model.id === current.modelId,
      })),
    });
  }
  return groups;
}

export interface ModelMenuHandlers {
  onSelect(selection: ModelMenuSelection): void;
  onOpenPreferences(): void;
}

export interface ModelMenuHandle {
  open(
    anchor: HTMLElement,
    document: ProfilesDocument,
    current: ModelMenuCurrent,
  ): void;
  close(): void;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function checkIcon(doc: Document): Element {
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "14");
  svg.setAttribute("height", "14");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  const path = doc.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "m5 13 4 4 10-10");
  svg.append(path);
  return svg;
}

export function openPreferencesPane(): void {
  const internal = (
    globalThis as {
      Zotero?: { Utilities?: { Internal?: Record<string, any> } };
    }
  ).Zotero?.Utilities?.Internal;
  internal?.openPreferences?.();
}

/** 模型选择 popover：按配置分组，当前项带勾选，无配置时给偏好设置引导。 */
export function createModelMenu(
  win: Window,
  handlers: ModelMenuHandlers,
): ModelMenuHandle {
  let popover: HTMLElement | null = null;
  let anchorElement: HTMLElement | null = null;

  const close = () => {
    if (!popover) {
      return;
    }
    popover.remove();
    popover = null;
    win.document.removeEventListener("pointerdown", onPointerDown, true);
    win.document.removeEventListener("keydown", onKeyDown, true);
    anchorElement?.focus();
    anchorElement = null;
  };

  const onPointerDown = (event: Event) => {
    if (popover && !popover.contains(event.target as Node)) {
      close();
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };

  const position = (anchor: HTMLElement) => {
    if (!popover) {
      return;
    }
    const rect = anchor.getBoundingClientRect();
    popover.style.position = "fixed";
    popover.style.left = `${Math.max(8, rect.left)}px`;
    popover.style.minWidth = `${rect.width}px`;
    popover.style.bottom = `${Math.max(8, win.innerHeight - rect.top + 4)}px`;
  };

  const item = (doc: Document, label: string, current: boolean) => {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "zah-menu-item";
    button.setAttribute("role", "menuitem");
    button.setAttribute("aria-selected", String(current));
    if (current) {
      button.append(checkIcon(doc));
    }
    const text = doc.createElement("span");
    text.textContent = label;
    button.append(text);
    return button;
  };

  return {
    open(anchor, document, current) {
      close();
      const doc = anchor.ownerDocument as Document;
      popover = doc.createElement("div");
      popover.className = "zah-popover zah-model-menu";
      popover.setAttribute("role", "menu");
      anchorElement = anchor;

      const groups = modelMenuGroups(document, current);
      if (!groups.length) {
        const empty = item(doc, MODEL_MENU_EMPTY_LABEL, false);
        empty.addEventListener("click", () => {
          close();
          handlers.onOpenPreferences();
        });
        popover.append(empty);
      } else {
        for (const group of groups) {
          const heading = doc.createElement("div");
          heading.className = "zah-menu-group";
          heading.setAttribute("role", "presentation");
          heading.textContent = group.profileName;
          popover.append(heading);
          for (const entry of group.models) {
            const button = item(doc, entry.label, entry.current);
            button.addEventListener("click", () => {
              close();
              handlers.onSelect({
                profileId: entry.profileId,
                modelId: entry.modelId,
              });
            });
            popover.append(button);
          }
        }
      }

      (doc.body ?? doc.documentElement)?.append(popover);
      position(anchor);
      doc.addEventListener("pointerdown", onPointerDown, true);
      doc.addEventListener("keydown", onKeyDown, true);
    },

    close,
  };
}
