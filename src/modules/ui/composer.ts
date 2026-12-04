import type { Draft } from "../draft/draft";
import { createIcon } from "./icons";
import { createSelectionChipRow } from "./selectionChip";
import { createImageChips } from "./imageChips";
import type { ImageChip, SidebarState, UsageStatus } from "./state";

export interface ComposerHandlers {
  onDraft(text: string): void;
  onSend(): void;
  onStop(): void;
  /** 对话级携带全文开关；不提供时开关置灰。 */
  setCarryFullText?(next: boolean): void;
  onOpenModelMenu?(anchor: HTMLElement): void;
  /** 没有可用模型时按钮直接给配置入口，不再弹只重复空态文案的菜单。 */
  onOpenPreferences?(): void;
  /** 粘贴或文件选择得到的图片，交给输入层的格式 / 数量 / 压缩流程。 */
  addImageFiles?(files: File[]): void;
  removeImage?(hash: string): void;
  onRemoveSelection?(): void;
  imageThumbnail?(hash: string): Promise<string | null>;
}

const MIN_HEIGHT_PX = 44;
const MAX_HEIGHT_PX = 160;

/** 输入草稿图片的 chip：能否发送由当前模型的多模态能力决定。 */
export function draftImageChips(
  draft: Draft,
  multimodal: boolean,
): ImageChip[] {
  return draft.images.map((entry) => ({
    hash: entry.hash,
    byteLength: entry.byteLength,
    sent: multimodal,
  }));
}

export type SlashCommand =
  | { kind: "text" }
  | { kind: "new" }
  | { kind: "retry" }
  | { kind: "unknown"; command: string };

/**
 * `/new`、`/retry` 与未知快捷命令的识别：快捷命令本身不发送、不进入对话区，
 * 也不做自动补全。
 */
export function parseSlashCommand(text: string): SlashCommand {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) {
    return { kind: "text" };
  }
  const command = trimmed.split(/\s+/)[0] ?? trimmed;
  if (command === "/new") {
    return { kind: "new" };
  }
  if (command === "/retry") {
    return { kind: "retry" };
  }
  return { kind: "unknown", command };
}

function usageText(usage: UsageStatus): string {
  if (!usage.hasUsage) {
    return "";
  }
  const parts: string[] = [];
  if (usage.cachedPercent !== null) {
    parts.push(`缓存命中 ${usage.cachedPercent}%`);
  }
  if (usage.contextPercent !== null) {
    parts.push(`上下文 ${usage.contextPercent}%`);
  }
  if (usage.tokensText) {
    parts.push(usage.tokensText);
  }
  return parts.join(" · ");
}

function modelText(state: SidebarState): string {
  const current = state.models.current;
  if (!current) {
    return "未配置模型，点击配置";
  }
  return `${current.profileName} · ${current.modelName}`;
}

/**
 * 输入区渲染 = f(state)：DOM 骨架只建一次，之后每次只同步文本、图标与
 * 可用态，避免每次流式增量重建 textarea 造成光标丢失。
 */
export type ComposerRenderer = (state: SidebarState) => void;

export function createComposer(
  root: HTMLElement,
  handlers: ComposerHandlers,
): ComposerRenderer {
  const doc = root.ownerDocument as Document;
  root.classList.add("zah-composer");

  const notice = doc.createElement("div");
  notice.className = "zah-notice";
  notice.hidden = true;

  const unknown = doc.createElement("div");
  unknown.className = "zah-unknown-command";
  unknown.hidden = true;

  const chipsRoot = doc.createElement("div");
  chipsRoot.hidden = true;
  const renderChips = createImageChips(chipsRoot, {
    thumbnail: (hash) =>
      handlers.imageThumbnail?.(hash) ?? Promise.resolve(null),
    onRemove: (hash) => handlers.removeImage?.(hash),
  });

  const toolbar = doc.createElement("div");
  toolbar.className = "zah-toolbar";

  const textarea = doc.createElement("textarea");
  textarea.className = "zah-textarea";
  textarea.rows = 2;
  textarea.placeholder = "提问，或 /new 新建对话 · /retry 撤回上一条";

  const footer = doc.createElement("div");
  footer.className = "zah-footer";
  const status = doc.createElement("div");
  status.className = "zah-status";
  const modelButton = doc.createElement("button");
  modelButton.type = "button";
  modelButton.className = "zah-model-button";
  modelButton.title = "选择模型";
  modelButton.setAttribute("aria-haspopup", "menu");
  /** 按钮在「弹模型菜单」与「打开偏好设置」两种行为间切换，只在 render 里更新。 */
  let hasModel = false;
  modelButton.addEventListener("click", () => {
    if (hasModel) {
      handlers.onOpenModelMenu?.(modelButton);
      return;
    }
    handlers.onOpenPreferences?.();
  });
  footer.append(status, modelButton);

  root.append(notice, chipsRoot, unknown, toolbar, textarea, footer);
  const selectionChipRow = createSelectionChipRow(root, {
    onRemoveSelection: () => handlers.onRemoveSelection?.(),
  });
  root.insertBefore(selectionChipRow, toolbar);

  let composing = false;
  textarea.addEventListener("compositionstart", () => {
    composing = true;
  });
  textarea.addEventListener("compositionend", () => {
    composing = false;
  });
  textarea.addEventListener("input", () => {
    handlers.onDraft(textarea.value);
  });
  textarea.addEventListener("keydown", (event: KeyboardEvent) => {
    if (event.key !== "Enter" || event.shiftKey) {
      return;
    }
    if (composing || event.isComposing) {
      return;
    }
    event.preventDefault();
    if (textarea.value.trim()) {
      handlers.onSend();
    }
  });
  const sendSlot = doc.createElement("div");
  sendSlot.className = "zah-send-slot";

  const stopButton = doc.createElement("button");
  stopButton.type = "button";
  stopButton.className = "zah-icon-button zah-stop";
  stopButton.title = "停止";
  stopButton.append(createIcon(doc, "square"));
  stopButton.addEventListener("click", () => handlers.onStop());

  const sendButton = doc.createElement("button");
  sendButton.type = "button";
  sendButton.className = "zah-icon-button zah-send";
  sendButton.title = "发送";
  sendButton.append(createIcon(doc, "arrow-up"));
  sendButton.addEventListener("click", () => handlers.onSend());

  sendSlot.append(sendButton, stopButton);
  toolbar.append(sendSlot);

  const fileInput = doc.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.multiple = true;
  fileInput.hidden = true;
  fileInput.addEventListener("change", () => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = "";
    if (files.length) {
      handlers.addImageFiles?.(files);
    }
  });

  const imageButton = doc.createElement("button");
  imageButton.type = "button";
  imageButton.className = "zah-icon-button zah-image-button";
  imageButton.title = "添加图片";
  imageButton.append(createIcon(doc, "image"));
  imageButton.addEventListener("click", () => fileInput.click());
  toolbar.prepend(imageButton);
  root.append(fileInput);

  let carryFullText = false;
  const fullTextToggle = doc.createElement("button");
  fullTextToggle.type = "button";
  fullTextToggle.className = "zah-fulltext-toggle";
  fullTextToggle.title = "携带全文";
  fullTextToggle.setAttribute("role", "switch");
  const fullTextLabel = doc.createElement("span");
  fullTextLabel.textContent = "携带全文";
  const fullTextTrack = doc.createElement("span");
  fullTextTrack.className = "zah-fulltext-track";
  const fullTextKnob = doc.createElement("span");
  fullTextKnob.className = "zah-fulltext-knob";
  fullTextTrack.append(fullTextKnob);
  fullTextToggle.append(fullTextLabel, fullTextTrack);
  fullTextToggle.addEventListener("click", () => {
    handlers.setCarryFullText?.(!carryFullText);
  });
  toolbar.prepend(fullTextToggle);

  textarea.addEventListener("paste", (event: ClipboardEvent) => {
    const files = Array.from(event.clipboardData?.files ?? []).filter((file) =>
      file.type.startsWith("image/"),
    );
    if (!files.length) {
      return;
    }
    event.preventDefault();
    handlers.addImageFiles?.(files);
  });

  const resize = () => {
    textarea.style.height = "auto";
    const content = textarea.scrollHeight;
    const next = Math.min(Math.max(content, MIN_HEIGHT_PX), MAX_HEIGHT_PX);
    textarea.style.height = `${next}px`;
    textarea.classList.toggle("zah-textarea-at-max", content > MAX_HEIGHT_PX);
  };
  resize();

  const render = (state: SidebarState) => {
    const composer = state.composer;
    const multimodal = state.models.current?.multimodal === true;

    notice.hidden = !state.notice;
    if (state.notice) {
      notice.textContent = state.notice.text;
      notice.dataset.kind = state.notice.kind;
    }

    unknown.hidden = !composer.unknownCommand;
    if (composer.unknownCommand) {
      unknown.textContent = `未知命令 ${composer.unknownCommand}`;
    }

    renderChips(draftImageChips(composer.draft, multimodal));
    selectionChipRow.render(composer.draft.selection);

    sendSlot.dataset.streaming = String(composer.streaming);
    sendButton.disabled = !composer.sendEnabled;
    sendButton.tabIndex = composer.streaming ? -1 : 0;
    sendButton.setAttribute("aria-hidden", String(composer.streaming));
    stopButton.tabIndex = composer.streaming ? 0 : -1;
    stopButton.setAttribute("aria-hidden", String(!composer.streaming));

    if (textarea.value !== composer.draft.text) {
      textarea.value = composer.draft.text;
      resize();
    }
    textarea.disabled = false;

    status.textContent = usageText(state.usage);
    modelButton.textContent = modelText(state);
    // 没有可用模型时菜单只会重复按钮上的空态文案，直接给配置入口。
    hasModel = !!state.models.current;
    modelButton.dataset.configured = String(hasModel);
    modelButton.title = hasModel ? "选择模型" : "打开偏好设置配置模型";
    modelButton.setAttribute("aria-haspopup", hasModel ? "menu" : "false");
    modelButton.disabled = !(hasModel
      ? handlers.onOpenModelMenu
      : handlers.onOpenPreferences);

    carryFullText = state.conversation.carryFullText;
    fullTextToggle.setAttribute("aria-checked", String(carryFullText));
    fullTextToggle.disabled = !handlers.setCarryFullText || composer.streaming;
  };

  return render;
}
