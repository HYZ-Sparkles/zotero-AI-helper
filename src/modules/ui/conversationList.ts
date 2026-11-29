import { trashExpiryLabel, type TrashEntry } from "../conversation/trash";
import { createIcon } from "./icons";

export const CONVERSATION_LIST_EMPTY_LABEL = "还没有其他对话";
export const TRASH_ENTRY_LABEL = "回收站";
export const TRASH_EMPTY_LABEL = "回收站是空的";
export const TRASH_VIEW_BACK_LABEL = "返回对话列表";
export const TRASH_DELETED_PREFIX = "删除于";
export const RESTORE_LABEL = "恢复";
export const PURGE_LABEL = "彻底删除";
export const RENAME_TITLE = "重命名";
export const TRASH_TITLE = "移入回收站";
export const SWITCH_TITLE = "切换对话";

export interface ConversationListItem {
  id: string;
  title: string;
  updatedAt: number;
  current: boolean;
  /** false 表示对话尚未落盘（首条提问前的新对话），不提供移入回收站。 */
  trashable: boolean;
}

export interface ConversationListState {
  items: ConversationListItem[];
  trashCount: number;
  /** 回收站行；缺省时按空回收站渲染。 */
  trash?: TrashEntry[];
}

export interface ConversationListHandlers {
  onSwitch(conversationId: string): void;
  onRename(conversationId: string, title: string): void;
  onTrash(conversationId: string): void;
  onRestore?(conversationId: string): void;
  onPurge?(conversationId: string): void;
}

export interface ConversationListHandle {
  open(anchor: HTMLElement, state: ConversationListState): void;
  close(): void;
}

const MINUTE_MS = 60_000;

function dayStart(win: Window, moment: number): number {
  const date = new win.Date(moment);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** 列表右侧相对时间：`3 分钟前` / `昨天` / `11 月 20 日`。 */
export function relativeTime(now: number, moment: number, win: Window): string {
  const elapsed = now - moment;
  if (elapsed < MINUTE_MS) {
    return "刚刚";
  }
  if (elapsed < 60 * MINUTE_MS) {
    return `${Math.floor(elapsed / MINUTE_MS)} 分钟前`;
  }
  const today = dayStart(win, now);
  const day = dayStart(win, moment);
  if (day === today - 24 * 60 * MINUTE_MS) {
    return "昨天";
  }
  const date = new win.Date(moment);
  if (date.getFullYear() === new win.Date(now).getFullYear()) {
    return `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
  }
  return `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

/**
 * 当前对话标题打开的列表 popover：没有独立头部、没有第二个新建入口，
 * 列表项支持切换、手动重命名与移入回收站，底部是回收站入口。
 */
export function createConversationList(
  win: Window,
  handlers: ConversationListHandlers,
): ConversationListHandle {
  const doc = win.document;
  let popover: HTMLElement | null = null;
  let anchorElement: HTMLElement | null = null;
  let state: ConversationListState | null = null;
  let view: "list" | "trash" = "list";
  let rows: HTMLElement[] = [];
  let focusedIndex = -1;

  const close = () => {
    if (!popover) {
      return;
    }
    popover.remove();
    popover = null;
    state = null;
    rows = [];
    focusedIndex = -1;
    doc.removeEventListener("pointerdown", onPointerDown, true);
    const anchor = anchorElement;
    anchorElement = null;
    if (anchor?.isConnected) {
      anchor.focus();
    }
  };

  const onPointerDown = (event: Event) => {
    if (popover && !popover.contains(event.target as Node)) {
      close();
    }
  };

  const focusRow = (index: number) => {
    if (index < 0 || index >= rows.length) {
      return;
    }
    focusedIndex = index;
    rows[index]?.focus();
  };

  const iconButton = (
    icon: "pencil" | "trash-2",
    title: string,
  ): HTMLButtonElement => {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "zah-icon-button";
    button.title = title;
    button.setAttribute("aria-label", title);
    button.append(createIcon(doc, icon));
    return button;
  };

  const select = (item: ConversationListItem) => {
    close();
    if (!item.current) {
      handlers.onSwitch(item.id);
    }
  };

  const startRename = (item: ConversationListItem, title: HTMLElement) => {
    const input = doc.createElement("input");
    input.type = "text";
    input.className = "zah-conversation-rename";
    input.value = item.title;
    input.setAttribute("aria-label", RENAME_TITLE);
    title.replaceWith(input);
    input.focus();
    input.select();
    let settled = false;
    const finish = (commit: boolean) => {
      if (settled) {
        return;
      }
      settled = true;
      const value = input.value.trim();
      if (commit && value && value !== item.title) {
        item.title = value;
        title.textContent = value;
        handlers.onRename(item.id, value);
      }
      input.replaceWith(title);
      focusRow(focusedIndex);
    };
    input.addEventListener("click", (event: Event) => event.stopPropagation());
    input.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        finish(true);
      } else if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finish(false);
      }
    });
    input.addEventListener("blur", () => finish(true));
  };

  const trash = (item: ConversationListItem) => {
    if (!state || !item.trashable) {
      return;
    }
    handlers.onTrash(item.id);
    state.items = state.items.filter((entry) => entry.id !== item.id);
    state.trashCount += 1;
    if (state.trash) {
      state.trash = [
        {
          id: item.id,
          title: item.title,
          updatedAt: item.updatedAt,
          deletedAt: Date.now(),
        },
        ...state.trash,
      ];
    }
    render();
  };

  const restore = (item: TrashEntry) => {
    if (!state) {
      return;
    }
    handlers.onRestore?.(item.id);
    state.trash = (state.trash ?? []).filter((entry) => entry.id !== item.id);
    state.trashCount = Math.max(0, state.trashCount - 1);
    state.items = [
      ...state.items,
      {
        id: item.id,
        title: item.title,
        updatedAt: item.updatedAt,
        current: false,
        trashable: true,
      },
    ].sort((left, right) => right.updatedAt - left.updatedAt);
    render();
  };

  const purge = (item: TrashEntry) => {
    if (!state) {
      return;
    }
    handlers.onPurge?.(item.id);
    state.trash = (state.trash ?? []).filter((entry) => entry.id !== item.id);
    state.trashCount = Math.max(0, state.trashCount - 1);
    render();
  };

  const textRow = (label: string, onActivate: () => void): HTMLElement => {
    const button = doc.createElement("button");
    button.type = "button";
    button.className = "zah-conversation-trash";
    button.textContent = label;
    button.addEventListener("click", (event: Event) => {
      event.stopPropagation();
      onActivate();
    });
    return button;
  };

  const rowKeyboard = (element: HTMLElement, onActivate?: () => void) => {
    element.addEventListener("focus", () => {
      focusedIndex = rows.indexOf(element);
    });
    element.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        focusRow(Math.min(focusedIndex + 1, rows.length - 1));
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        focusRow(Math.max(focusedIndex - 1, 0));
      } else if (event.key === "Enter" && onActivate) {
        event.preventDefault();
        onActivate();
      } else if (event.key === "Escape") {
        event.preventDefault();
        close();
      }
    });
  };

  const row = (item: ConversationListItem, now: number): HTMLElement => {
    const element = doc.createElement("div");
    element.className = "zah-conversation-item";
    element.setAttribute("role", "option");
    element.setAttribute("aria-selected", String(item.current));
    element.dataset.conversationId = item.id;
    element.tabIndex = -1;

    const title = doc.createElement("span");
    title.className = "zah-conversation-title";
    title.textContent = item.title;

    const time = doc.createElement("span");
    time.className = "zah-conversation-time";
    time.textContent = relativeTime(now, item.updatedAt, win);

    const actions = doc.createElement("span");
    actions.className = "zah-conversation-actions";
    const renameButton = iconButton("pencil", RENAME_TITLE);
    renameButton.addEventListener("click", (event: Event) => {
      event.stopPropagation();
      startRename(item, title);
    });
    actions.append(renameButton);
    if (item.trashable) {
      const trashButton = iconButton("trash-2", TRASH_TITLE);
      trashButton.addEventListener("click", (event: Event) => {
        event.stopPropagation();
        trash(item);
      });
      actions.append(trashButton);
    }

    element.append(title, time, actions);
    element.addEventListener("click", () => select(item));
    rowKeyboard(element, () => select(item));
    return element;
  };

  const trashRow = (item: TrashEntry, now: number): HTMLElement => {
    const element = doc.createElement("div");
    element.className = "zah-trash-item";
    element.dataset.conversationId = item.id;
    element.setAttribute("role", "option");
    element.setAttribute("aria-selected", "false");
    element.tabIndex = -1;

    const summary = doc.createElement("div");
    summary.className = "zah-conversation-item";

    const title = doc.createElement("span");
    title.className = "zah-conversation-title";
    title.textContent = item.title;

    const meta = doc.createElement("span");
    meta.className = "zah-conversation-time";
    meta.textContent = `${TRASH_DELETED_PREFIX} ${relativeTime(
      now,
      item.deletedAt,
      win,
    )} · ${trashExpiryLabel(now, item.deletedAt)}`;

    summary.append(title, meta);
    rowKeyboard(element);
    element.append(summary);
    if (handlers.onRestore) {
      element.append(textRow(RESTORE_LABEL, () => restore(item)));
    }
    if (handlers.onPurge) {
      element.append(textRow(PURGE_LABEL, () => purge(item)));
    }
    return element;
  };

  const renderList = (now: number) => {
    if (!popover || !state) {
      return;
    }
    for (const item of state.items) {
      const element = row(item, now);
      rows.push(element);
      popover.append(element);
    }
    if (state.items.length <= 1) {
      const empty = doc.createElement("div");
      empty.className = "zah-conversation-empty";
      empty.textContent = CONVERSATION_LIST_EMPTY_LABEL;
      popover.append(empty);
    }

    const footer = doc.createElement("div");
    footer.className = "zah-conversation-footer";
    const trashEntry = doc.createElement("button");
    trashEntry.type = "button";
    trashEntry.className = "zah-conversation-trash";
    const trashCount = state.trash?.length ?? state.trashCount;
    trashEntry.disabled = trashCount === 0;
    trashEntry.setAttribute("aria-disabled", String(trashCount === 0));
    trashEntry.append(createIcon(doc, "trash-2"));
    const trashLabel = doc.createElement("span");
    trashLabel.textContent = TRASH_ENTRY_LABEL;
    trashEntry.append(trashLabel);
    if (trashCount > 0) {
      const count = doc.createElement("span");
      count.className = "zah-conversation-trash-count";
      count.textContent = String(trashCount);
      trashEntry.append(count);
    }
    trashEntry.addEventListener("click", () => {
      view = "trash";
      render();
    });
    footer.append(trashEntry);
    popover.append(footer);
  };

  const renderTrash = (now: number) => {
    if (!popover || !state) {
      return;
    }
    popover.append(
      textRow(TRASH_VIEW_BACK_LABEL, () => {
        view = "list";
        render();
      }),
    );
    const items = state.trash ?? [];
    for (const item of items) {
      const element = trashRow(item, now);
      rows.push(element);
      popover.append(element);
    }
    if (!items.length) {
      const empty = doc.createElement("div");
      empty.className = "zah-conversation-empty";
      empty.textContent = TRASH_EMPTY_LABEL;
      popover.append(empty);
    }
  };

  const render = () => {
    if (!popover || !state) {
      return;
    }
    const now = Date.now();
    const previous = focusedIndex;
    popover.replaceChildren();
    rows = [];

    if (view === "trash") {
      renderTrash(now);
    } else {
      renderList(now);
    }

    if (rows.length) {
      focusRow(Math.min(Math.max(previous, 0), rows.length - 1));
    } else {
      focusedIndex = -1;
      popover.focus();
    }
  };

  return {
    open(anchor, nextState) {
      close();
      anchorElement = anchor;
      view = "list";
      state = {
        items: nextState.items.map((item) => ({ ...item })),
        trashCount: nextState.trashCount,
        trash: nextState.trash?.map((item) => ({ ...item })),
      };
      focusedIndex = Math.max(
        state.items.findIndex((item) => item.current),
        0,
      );
      const element = doc.createElement("div");
      element.className = "zah-popover zah-conversation-list";
      element.setAttribute("role", "listbox");
      element.setAttribute("aria-label", "对话列表");
      element.tabIndex = -1;
      element.addEventListener("keydown", (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.preventDefault();
          close();
        }
      });
      (doc.body ?? doc.documentElement)?.append(element);
      popover = element;
      render();

      const rect = anchor.getBoundingClientRect();
      element.style.position = "fixed";
      element.style.top = `${Math.round(rect.bottom + 4)}px`;
      element.style.minWidth = `${Math.max(200, Math.round(rect.width))}px`;
      element.style.left = `${Math.round(
        Math.min(Math.max(8, rect.left), Math.max(8, win.innerWidth - 224)),
      )}px`;

      doc.addEventListener("pointerdown", onPointerDown, true);
    },

    close,
  };
}
