import type {
  Conversation,
  ConversationDocument,
} from "../conversation/schema";
import { attachmentDebugMetadata } from "../conversation/attachmentKey";
import {
  applyAiTitle,
  ask,
  newConversation,
  rename,
  retractLastTurn,
  setCarryFullText,
  switchActive,
  trashConversation,
} from "../conversation/service";
import {
  createConversationRecord,
  emptyConversationDocument,
  loadConversationDocument,
  writeConversationDocument,
} from "../conversation/store";
import {
  purgeConversationAssets,
  restoreConversation,
  trashedConversations,
} from "../conversation/trash";
import {
  KEY_DECRYPT_SUMMARY,
  logError,
  logKeyDecryptFailure,
} from "../pipeline/errors";
import {
  createSelectionMaterial,
  selectionQuestionContext,
  setDraftSelection,
  takeDraftSelection,
} from "../context/materials";
import {
  cacheFullText,
  conversationFullText,
  extractReaderFullText,
  registerFullTextReference,
  type FullTextMaterial,
} from "../context/fullTextCache";
import type { ProfilesDocument } from "../profiles/schema";
import { resolveModel } from "../profiles/resolve";
import { decryptKey } from "../profiles/secrets";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
} from "../profiles/store";
import { createComposer, parseComposerCommand } from "./composer";
import {
  createConversationList,
  type ConversationListItem,
} from "./conversationList";
import { createModelMenu, openPreferencesPane } from "./modelMenu";
import type { Notice, PanelState } from "./state";
import { derivePanelState } from "./state";
import { createThread } from "./thread";
import { addImageRefs } from "../conversation/service";
import type { ImageEntry } from "../conversation/schema";
import { intakeImages, noticeText } from "../images/process";
import { loadImageDataURL, loadImageRefs, saveImage } from "../images/store";
import type { ImageChip } from "./state";

const STYLE_SHEETS = [
  "tokens.css",
  "base.css",
  "thread.css",
  "composer.css",
  "menus.css",
  "answer.css",
];

const NOTICE_TIMEOUT_MS = 4000;
const SCANNED_FULL_TEXT_NOTICE =
  "扫描版 PDF 没有可提取的文字，可截图后作为图片提问";

export interface PanelContext {
  body: HTMLElement;
  attachmentKey: string;
  libraryID: number;
  title: string;
  abstract: string;
  setHeaderTitle(title: string): void;
}

export interface PanelHandle {
  dispose(): void;
}

/** section header、划选入口与命令复用的面板入口；面板卸载后为 null。 */
export interface PanelActivation {
  focusComposer(): void;
  startNewConversation(): void;
  openConversationList(): void;
}

const activations = new WeakMap<HTMLElement, PanelActivation>();

export function panelFor(body: HTMLElement): PanelActivation | null {
  return activations.get(body) ?? null;
}

function headerLabel(body: HTMLElement): HTMLElement | null {
  const host = body.closest("item-pane-custom-section");
  return (
    host?.querySelector<HTMLElement>("collapsible-section .head .label") ??
    host?.querySelector<HTMLElement>("collapsible-section .label") ??
    null
  );
}

export function ensurePanelStyles(doc: Document): void {
  const rootElement = doc.documentElement;
  if (!rootElement || rootElement.querySelector("link[data-zah-style]")) {
    return;
  }
  const ref = addon.data.config.addonRef;
  for (const sheet of STYLE_SHEETS) {
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.href = `chrome://${ref}/content/panel/${sheet}`;
    link.setAttribute("data-zah-style", sheet);
    rootElement.append(link);
  }
}

interface Session {
  context: PanelContext;
  document: ConversationDocument;
  conversation: Conversation;
  profiles: ProfilesDocument;
  draft: string;
  streaming: boolean;
  pending: { content: string; reasoning: string };
  notice: Notice | null;
  unknownCommand: string | null;
  /** 输入区草稿图片；发送时才计入引用计数。 */
  draftImages: Array<Omit<ImageChip, "sent">>;
  draftImageEntries: ImageEntry[];
  controller: AbortController | null;
  noticeTimer: ReturnType<typeof setTimeout> | null;
  saveFailureNotified: boolean;
  /** 正在进行的提问；新建对话前先等它结束，保证停止后的半截回答落盘。 */
  askTask: Promise<void> | null;
}

function lastProfileIdPref(): string {
  try {
    return readLastProfileId();
  } catch {
    return "";
  }
}

function activeConversationOf(
  document: ConversationDocument,
  profileId: string,
  modelId: string,
): Conversation {
  const active = document.conversations.find(
    (conversation) => conversation.id === document.activeConversationId,
  );
  return active ?? createConversationRecord({ profileId, modelId });
}

export async function mountPanel(context: PanelContext): Promise<PanelHandle> {
  ensurePanelStyles(context.body.ownerDocument as Document);

  const threadRoot = context.body.querySelector<HTMLElement>(
    '[data-zah="thread"]',
  );
  const composerRoot = context.body.querySelector<HTMLElement>(
    '[data-zah="composer"]',
  );
  if (!threadRoot || !composerRoot) {
    Zotero.debug("zotero-ai-helper: panel template missing");
    return { dispose() {} };
  }
  threadRoot.replaceChildren();
  composerRoot.replaceChildren();

  const profiles = await readProfiles();
  const resolved = resolveModel(profiles);
  const stored = await loadConversationDocument(context.attachmentKey);
  const debugMetadata = await attachmentDebugMetadata(
    context.attachmentKey,
    context.libraryID,
  );
  const storedDocument =
    stored.document ?? emptyConversationDocument(context.libraryID);
  const document =
    storedDocument.activeConversationId &&
    storedDocument.conversations.length > 0
      ? switchActive({
          document: storedDocument,
          profiles,
          conversationId: storedDocument.activeConversationId,
          lastProfileId: lastProfileIdPref(),
        })
      : storedDocument;
  const conversation = activeConversationOf(
    document,
    resolved?.profile.id ?? "",
    resolved?.model.id ?? "",
  );

  const session: Session = {
    context,
    document,
    conversation,
    profiles,
    draft: "",
    streaming: false,
    pending: { content: "", reasoning: "" },
    notice: null,
    unknownCommand: null,
    draftImages: [],
    draftImageEntries: [],
    controller: null,
    noticeTimer: null,
    saveFailureNotified: false,
    askTask: null,
  };

  const setNotice = (text: string, kind: Notice["kind"]) => {
    session.notice = { text, kind };
    if (session.noticeTimer) {
      clearTimeout(session.noticeTimer);
    }
    session.noticeTimer = setTimeout(() => {
      session.notice = null;
      session.noticeTimer = null;
      render();
    }, NOTICE_TIMEOUT_MS);
  };

  const currentState = (): PanelState =>
    derivePanelState({
      conversation: session.conversation,
      profiles: session.profiles,
      draft: session.draft,
      streaming: session.streaming,
      notice: session.notice,
      unknownCommand: session.unknownCommand,
      pending: session.pending,
      draftImages: session.draftImages,
      images: session.document.images,
    });

  const win = (context.body.ownerDocument as Document)
    .defaultView as unknown as Window;
  /** 文档里的图片条目 + 尚未入文档的草稿条目。 */
  const imageIndex = () => ({
    images: {
      ...(session.document.images ?? {}),
      ...Object.fromEntries(
        session.draftImageEntries.map((entry) => [entry.hash, entry]),
      ),
    },
  });

  const thumbnailCache = new Map<string, Promise<string | null>>();
  const imageThumbnail = (hash: string): Promise<string | null> => {
    const cached = thumbnailCache.get(hash);
    if (cached) {
      return cached;
    }
    const loading = loadImageDataURL(imageIndex(), hash);
    thumbnailCache.set(hash, loading);
    return loading;
  };

  const thread = createThread(threadRoot, { imageThumbnail });

  const conversationList = createConversationList(win, {
    onSwitch: (conversationId) => switchConversation(conversationId),
    onRename: (conversationId, title) =>
      renameConversation(conversationId, title),
    onTrash: (conversationId) => moveToTrash(conversationId),
    onRestore: (conversationId) => restoreTrashed(conversationId),
    onPurge: (conversationId) => purgeTrashed(conversationId),
  });
  const modelMenu = createModelMenu(win, {
    onSelect: (selection) => applyModelSelection(selection),
    onOpenPreferences: () => openPreferencesPane(),
  });
  const composer = createComposer(composerRoot, {
    onDraft: (text: string) => {
      session.draft = text;
      session.unknownCommand = null;
      render();
    },
    onSend: () => {
      session.askTask = send();
      void session.askTask;
    },
    onStop: () => {
      session.controller?.abort();
    },
    setCarryFullText: (next: boolean) => {
      void applyCarryFullText(next);
    },
    onOpenModelMenu: (anchor: HTMLElement) => {
      modelMenu.open(anchor, session.profiles, {
        profileId: session.conversation.currentProfileId,
        modelId:
          session.conversation.modelByProfile[
            session.conversation.currentProfileId
          ],
      });
    },
    addImageFiles: (files: File[]) => {
      void addDraftImages(files);
    },
    removeImage: (hash: string) => {
      session.draftImages = session.draftImages.filter(
        (chip) => chip.hash !== hash,
      );
      session.draftImageEntries = session.draftImageEntries.filter(
        (entry) => entry.hash !== hash,
      );
      render();
    },
    imageThumbnail,
  });

  async function addDraftImages(files: File[]): Promise<void> {
    const doc = context.body.ownerDocument as Document;
    const win = doc.defaultView as Window | null;
    if (!win) {
      setNotice("图片未能读取，详情见日志", "danger");
      render();
      return;
    }
    const multimodal =
      resolveModel(
        session.profiles,
        session.conversation.currentProfileId,
        session.conversation.modelByProfile[
          session.conversation.currentProfileId
        ],
      )?.model.multimodal === true;
    const intake = await intakeImages({
      files,
      multimodal,
      acceptedCount: session.draftImages.length,
      win,
    });
    const known = new Set(session.draftImages.map((chip) => chip.hash));
    for (const image of intake.images) {
      try {
        const entry = await saveImage(image);
        if (known.has(entry.hash)) {
          continue;
        }
        known.add(entry.hash);
        session.draftImageEntries = [...session.draftImageEntries, entry];
        session.draftImages = [
          ...session.draftImages,
          { hash: entry.hash, byteLength: entry.byteLength },
        ];
      } catch (error) {
        logError(error);
        intake.notices.push("图片保存失败，详情见日志");
      }
    }
    const notice = noticeText(intake.notices);
    if (notice) {
      setNotice(notice, "warning");
    }
    render();
  }

  /**
   * 对话要用的整篇文本：先用文档里已缓存的版本，没有才向 Reader 提取一次并缓存；
   * 扫描版或无文本层返回 null，由调用方拒绝打开开关。
   */
  async function resolveFullText(): Promise<FullTextMaterial | null> {
    const cached = conversationFullText(session.document, session.conversation);
    if (cached) {
      return cached;
    }
    const extracted = await extractReaderFullText(win);
    if (!extracted) {
      return null;
    }
    Zotero.debug("zotero-ai-helper: 整篇全文提取");
    session.document = cacheFullText(session.document, extracted);
    return extracted;
  }

  async function applyCarryFullText(next: boolean): Promise<void> {
    const fullText = next ? await resolveFullText() : null;
    if (next && !fullText) {
      setNotice(SCANNED_FULL_TEXT_NOTICE, "warning");
      render();
      return;
    }
    const applied = setCarryFullText({
      document: session.document,
      conversation: session.conversation,
      carryFullText: next,
      ...(fullText ? { fullText } : {}),
    });
    session.document = applied.document;
    session.conversation = applied.conversation;
    render();
    await persist();
  }

  let headerTitle = "";
  let headerAnchor: HTMLElement | null = null;
  const onHeaderClick = (event: Event) => {
    event.stopPropagation();
    openConversationList();
  };

  function render(): void {
    const state = currentState();
    thread(state);
    composer(state);
    if (state.conversation.title !== headerTitle) {
      headerTitle = state.conversation.title;
      context.setHeaderTitle(headerTitle);
      syncHeaderAnchor();
    }
  }

  /** 宿主更新 section 标题后可能替换 label 节点，因此每次标题变化都重挂监听。 */
  function syncHeaderAnchor(): HTMLElement | null {
    const label = headerLabel(context.body);
    if (label === headerAnchor) {
      return headerAnchor;
    }
    headerAnchor?.removeEventListener("click", onHeaderClick);
    headerAnchor = label;
    if (label) {
      label.tabIndex = -1;
      label.addEventListener("click", onHeaderClick);
    }
    return headerAnchor;
  }

  function focusComposer(): void {
    composerRoot?.querySelector<HTMLElement>("textarea")?.focus();
  }

  function openConversationList(): void {
    const anchor = syncHeaderAnchor();
    if (!anchor) {
      return;
    }
    const items: ConversationListItem[] = session.document.conversations
      .filter((item) => !item.deletedAt)
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .map((item) => ({
        id: item.id,
        title: item.title,
        updatedAt: item.updatedAt,
        current: item.id === session.conversation.id,
        trashable: true,
      }));
    conversationList.open(anchor, {
      items,
      trashCount: session.document.conversations.filter(
        (item) => item.deletedAt,
      ).length,
      trash: trashedConversations(session.document),
    });
  }

  function startNewConversation(): void {
    void (async () => {
      conversationList.close();
      if (session.streaming && session.controller) {
        session.controller.abort();
        await session.askTask;
      }
      const starting = resolveModel(session.profiles);
      const result = newConversation({
        document: session.document,
        conversation: session.conversation,
        profileId: starting?.profile.id ?? "",
        modelId: starting?.model.id ?? "",
      });
      if (!result.created) {
        return;
      }
      session.document = result.document;
      session.conversation = result.conversation;
      session.draft = "";
      session.draftImages = [];
      session.draftImageEntries = [];
      session.unknownCommand = null;
      session.pending = { content: "", reasoning: "" };
      render();
      focusComposer();
    })();
  }

  /**
   * `/retry`：撤回最后一轮并把可见材料回填输入区，只回填、不自动发送；
   * 没有可撤回的一轮时内联提示，不发请求也不改对话。
   */
  function retryLastTurn(): void {
    void (async () => {
      if (session.streaming && session.controller) {
        session.controller.abort();
        await session.askTask;
      }
      const retracted = retractLastTurn({ conversation: session.conversation });
      if (!retracted.draft) {
        setNotice("没有可重试的轮次", "info");
        render();
        return;
      }
      const images = retracted.draft.imageHashes
        .map((hash) => session.document.images?.[hash])
        .filter((entry): entry is ImageEntry => Boolean(entry));
      session.conversation = retracted.conversation;
      session.draft = retracted.draft.text;
      session.draftImageEntries = images;
      session.draftImages = images.map((entry) => ({
        hash: entry.hash,
        byteLength: entry.byteLength,
      }));
      setDraftSelection(
        context.body,
        retracted.draft.selection
          ? createSelectionMaterial(
              retracted.draft.selection.text,
              retracted.draft.selection.pageLabels,
            )
          : null,
      );
      session.unknownCommand = null;
      session.pending = { content: "", reasoning: "" };
      render();
      focusComposer();
      await persist();
    })();
  }

  function switchConversation(conversationId: string): void {
    const next = switchActive({
      document: session.document,
      profiles: session.profiles,
      conversationId,
      lastProfileId: lastProfileIdPref(),
    });
    if (next === session.document) {
      return;
    }
    session.document = next;
    session.conversation =
      next.conversations.find(
        (item) => item.id === next.activeConversationId,
      ) ?? session.conversation;
    session.unknownCommand = null;
    session.pending = { content: "", reasoning: "" };
    render();
    void persist();
  }

  function renameConversation(conversationId: string, title: string): void {
    const next = rename({
      document: session.document,
      conversationId,
      title,
    });
    if (next === session.document) {
      return;
    }
    session.document = next;
    session.conversation =
      next.conversations.find((item) => item.id === conversationId) ??
      session.conversation;
    render();
    void persist();
  }

  function settleAiTitle(conversationId: string, content: string | null): void {
    const applied = applyAiTitle({
      document: session.document,
      conversationId,
      content: content ?? "",
    });
    if (!applied) {
      return;
    }
    session.document = applied.document;
    if (applied.conversation.id === session.conversation.id) {
      session.conversation = applied.conversation;
    }
    render();
    void persist();
  }

  function moveToTrash(conversationId: string): void {
    const starting = resolveModel(session.profiles);
    const next = trashConversation({
      document: session.document,
      conversationId,
      profileId: starting?.profile.id ?? "",
      modelId: starting?.model.id ?? "",
    });
    if (next === session.document) {
      return;
    }
    session.document = next;
    session.conversation =
      next.conversations.find(
        (item) => item.id === next.activeConversationId,
      ) ?? session.conversation;
    session.pending = { content: "", reasoning: "" };
    render();
    void persist();
  }

  function restoreTrashed(conversationId: string): void {
    session.document = restoreConversation({
      document: session.document,
      conversationId,
    });
    render();
    void persist();
  }

  function purgeTrashed(conversationId: string): void {
    void purgeConversationAssets({
      attachmentKey: context.attachmentKey,
      document: session.document,
      conversationId,
    }).then((outcome) => {
      session.document = outcome.document;
      render();
      return persist();
    });
  }

  function applyModelSelection(selection: {
    profileId: string;
    modelId: string;
  }): void {
    session.conversation = {
      ...session.conversation,
      currentProfileId: selection.profileId,
      modelByProfile: {
        ...session.conversation.modelByProfile,
        [selection.profileId]: selection.modelId,
      },
    };
    writeLastProfileId(selection.profileId);
    render();
    void persist();
  }

  async function persist(): Promise<void> {
    const conversations = session.document.conversations
      .filter((item) => item.id !== session.conversation.id)
      .concat(session.conversation)
      .filter((item) => item.turns.length > 0);
    const next: ConversationDocument = {
      ...session.document,
      ...debugMetadata,
      activeConversationId: session.conversation.id,
      conversations,
    };
    session.document = next;
    try {
      await writeConversationDocument(context.attachmentKey, next);
    } catch (error) {
      logError(error);
      if (!session.saveFailureNotified) {
        session.saveFailureNotified = true;
        setNotice("对话保存失败，详情见日志", "danger");
      }
    }
  }

  async function send(): Promise<void> {
    const command = parseComposerCommand(session.draft);
    if (command.kind === "unknown") {
      session.unknownCommand = command.command;
      render();
      return;
    }
    if (command.kind === "new") {
      session.draft = "";
      session.unknownCommand = null;
      render();
      startNewConversation();
      return;
    }
    if (command.kind === "retry") {
      session.draft = "";
      session.unknownCommand = null;
      render();
      retryLastTurn();
      return;
    }
    if (session.streaming) {
      return;
    }
    const text = session.draft.trim();
    if (!text) {
      return;
    }
    const resolvedModel = resolveModel(
      session.profiles,
      session.conversation.currentProfileId,
      session.conversation.modelByProfile[
        session.conversation.currentProfileId
      ],
    );
    if (!resolvedModel) {
      setNotice("尚未配置模型 · 打开偏好设置", "warning");
      render();
      return;
    }
    let apiKey: string;
    try {
      apiKey = await decryptKey(resolvedModel.profile.keyCipher);
    } catch (error) {
      logKeyDecryptFailure(error);
      setNotice(KEY_DECRYPT_SUMMARY, "danger");
      render();
      return;
    }
    if (!apiKey.trim()) {
      setNotice("请先在偏好设置中填写测试密钥", "warning");
      render();
      return;
    }

    const imageHashes = session.draftImages.map((chip) => chip.hash);
    const imageEntries = session.draftImageEntries.filter((entry) =>
      imageHashes.includes(entry.hash),
    );
    const historyHashes = session.conversation.turns.flatMap((turn) =>
      turn.kind === "question" ? turn.context.imageHashes : [],
    );
    const images = await loadImageRefs(imageIndex(), [
      ...historyHashes,
      ...imageHashes,
    ]);
    const fullText = session.conversation.carryFullText
      ? await resolveFullText()
      : null;
    if (session.conversation.carryFullText && !fullText) {
      setNotice(SCANNED_FULL_TEXT_NOTICE, "warning");
      render();
      return;
    }

    const controller = new AbortController();
    session.controller = controller;
    session.streaming = true;
    session.pending = { content: "", reasoning: "" };
    session.draft = "";
    session.draftImages = [];
    session.draftImageEntries = [];
    session.unknownCommand = null;
    session.notice = null;
    const selection = takeDraftSelection(context.body);
    render();

    try {
      const result = await ask({
        conversation: session.conversation,
        profile: resolvedModel.profile,
        model: resolvedModel.model,
        apiKey,
        question: text,
        pageTexts: selection?.pageTexts,
        attachment: {
          title: context.title,
          abstract: context.abstract,
          ...(fullText ? { fullText: fullText.text } : {}),
        },
        context: {
          ...(selection
            ? selectionQuestionContext(
                selection,
                session.conversation.carryFullText,
              )
            : {}),
          imageHashes,
          carryFullText: session.conversation.carryFullText,
          ...(fullText ? { fullTextHash: fullText.hash } : {}),
        },
        images,
        signal: controller.signal,
        onUpdate: (progress) => {
          session.pending = {
            content: progress.content,
            reasoning: progress.reasoning,
          };
          render();
        },
      });
      session.conversation = result.conversation;
      if (result.titleTask) {
        void result.titleTask.then((content) =>
          settleAiTitle(result.conversation.id, content),
        );
      }
      const fullTextHash = result.question.context.fullTextHash;
      if (fullTextHash) {
        session.document = registerFullTextReference(
          session.document,
          fullTextHash,
        );
      }
      if (imageEntries.length) {
        const added = addImageRefs({
          document: session.document,
          entries: imageEntries,
        });
        session.document = added.document;
      }
    } catch {
      setNotice("请求未能发出，详情见日志", "danger");
    } finally {
      session.streaming = false;
      session.controller = null;
      session.pending = { content: "", reasoning: "" };
      if (session.conversation.turns.length) {
        await persist();
      }
      render();
    }
  }

  render();

  if (stored.status === "corrupt") {
    setNotice("对话文件无法读取，已隔离旧文件并从空对话开始", "danger");
    render();
  }

  activations.set(context.body, {
    focusComposer,
    startNewConversation,
    openConversationList,
  });

  syncHeaderAnchor();

  return {
    dispose() {
      session.controller?.abort();
      if (session.noticeTimer) {
        clearTimeout(session.noticeTimer);
      }
      activations.delete(context.body);
      headerAnchor?.removeEventListener("click", onHeaderClick);
      conversationList.close();
      modelMenu.close();
      threadRoot.replaceChildren();
      composerRoot.replaceChildren();
    },
  };
}
