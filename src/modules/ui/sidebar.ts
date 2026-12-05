import type {
  Conversation,
  ConversationDocument,
  QuestionTurn,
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
import { selectionQuestionMaterial } from "../materials/materials";
import {
  addImages,
  emptyDraft,
  fromRetracted,
  removeImage,
  withSelection,
  withText,
  type Draft,
  type Selection,
} from "../draft/draft";
import {
  cacheFullText,
  conversationFullText,
  extractReaderFullText,
  readerPdfDocument,
  registerFullTextReference,
  type FullTextMaterial,
} from "../materials/fullTextCache";
import { getPageText } from "../materials/pageText";
import type { ProfilesDocument } from "../profiles/schema";
import { resolveModel } from "../profiles/resolve";
import { decryptKey } from "../profiles/secrets";
import {
  readLastProfileId,
  readProfiles,
  readProfilesRevision,
  writeLastProfileId,
} from "../profiles/store";
import type { Transport } from "../pipeline/transport";
import { createAbortController } from "../../utils/abort";
import { createComposer, parseSlashCommand } from "./composer";
import {
  createConversationList,
  type ConversationListItem,
} from "./conversationList";
import { createModelMenu, openPreferencesPane } from "./modelMenu";
import type { Notice, SidebarState } from "./state";
import { deriveSidebarState } from "./state";
import { createThread } from "./thread";
import { addImageRefs } from "../conversation/service";
import type { ImageEntry } from "../conversation/schema";
import { intakeImages, noticeText } from "../images/process";
import { loadImageDataURL, loadImageRefs, saveImage } from "../images/store";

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

export interface SidebarContext {
  body: HTMLElement;
  attachmentKey: string;
  libraryID: number;
  title: string;
  abstract: string;
  setHeaderTitle(title: string): void;
  /** 请求注入点，缺省走真实 HTTP；e2e 用它截获侧边栏发出的请求体。 */
  transport?: Transport;
}

export interface SidebarHandle {
  dispose(): void;
}

/** section header、划选入口与快捷命令复用的侧边栏入口；侧边栏卸载后为 null。 */
export interface SidebarActivation {
  focusComposer(): void;
  startNewConversation(): void;
  openConversationList(): void;
  /** 划选「问 AI」把选中文字放进输入草稿；null 清空输入草稿里的选中文字。 */
  setDraftSelection(selection: Selection | null): void;
}

const activations = new WeakMap<HTMLElement, SidebarActivation>();

const sidebarResets = new Set<() => void>();

/** 清空全部对话后让已挂载的侧边栏丢掉旧文档，否则下一次写盘会把已删对话写回。 */
export function resetSidebarsAfterClearAll(): void {
  for (const reset of sidebarResets) {
    reset();
  }
}

export function sidebarFor(body: HTMLElement): SidebarActivation | null {
  return activations.get(body) ?? null;
}

function headerLabel(body: HTMLElement): HTMLElement | null {
  const host = body.closest("item-pane-custom-section");
  return (
    host?.querySelector<HTMLElement>("collapsible-section .head .title") ??
    host?.querySelector<HTMLElement>("collapsible-section .head .label") ??
    null
  );
}

export function ensureSidebarStyles(doc: Document): void {
  const rootElement = doc.documentElement;
  if (!rootElement || rootElement.querySelector("link[data-zah-style]")) {
    return;
  }
  const ref = addon.data.config.addonRef;
  for (const sheet of STYLE_SHEETS) {
    const link = doc.createElement("link");
    link.rel = "stylesheet";
    link.href = `chrome://${ref}/content/sidebar/${sheet}`;
    link.setAttribute("data-zah-style", sheet);
    rootElement.append(link);
  }
}

interface Session {
  context: SidebarContext;
  document: ConversationDocument;
  conversation: Conversation;
  profiles: ProfilesDocument;
  draft: Draft;
  streaming: boolean;
  streamingAnswer: { content: string; reasoning: string };
  /** 流式中的这一轮提问；请求结束后落回对话，这里清空。 */
  streamingQuestion: QuestionTurn | null;
  /** 本轮已存盘但还没进文档的图片，流式期间供提问块的缩略图用。 */
  streamingImages: ImageEntry[];
  notice: Notice | null;
  unknownCommand: string | null;
  controller: AbortController | null;
  noticeTimer: ReturnType<typeof setTimeout> | null;
  saveFailureNotified: boolean;
  /** 正在进行的提问；新建对话前先等它结束，保证停止后的半截回答落盘。 */
  askTask: Promise<void> | null;
  /** 偏好面板最近一次写盘的修订号：变了就重读配置。 */
  profilesRevision: number;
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

/**
 * 同一 body 的挂载按 body 串行：Zotero 可能连续触发 onRender，而两次挂载共用
 * 模板里的对话区 / 输入区容器，并发时会互相清空并留下两份控件。
 */
const mountQueues = new WeakMap<HTMLElement, Promise<unknown>>();

let mountSequence = 0;

export function mountSidebar(context: SidebarContext): Promise<SidebarHandle> {
  const previous = mountQueues.get(context.body) ?? Promise.resolve();
  const task = previous
    .catch(() => undefined)
    .then(() => mountSidebarNow(context));
  mountQueues.set(context.body, task);
  return task;
}

async function mountSidebarNow(
  context: SidebarContext,
): Promise<SidebarHandle> {
  ensureSidebarStyles(context.body.ownerDocument as Document);

  const threadRoot = context.body.querySelector<HTMLElement>(
    '[data-zah="thread"]',
  );
  const composerRoot = context.body.querySelector<HTMLElement>(
    '[data-zah="composer"]',
  );
  if (!threadRoot || !composerRoot) {
    Zotero.debug("zotero-ai-helper: sidebar template missing");
    return { dispose() {} };
  }
  threadRoot.replaceChildren();
  composerRoot.replaceChildren();
  const mountId = `m${++mountSequence}`;
  threadRoot.dataset.zahMount = mountId;
  composerRoot.dataset.zahMount = mountId;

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
    draft: emptyDraft(),
    streaming: false,
    streamingAnswer: { content: "", reasoning: "" },
    streamingQuestion: null,
    streamingImages: [],
    notice: null,
    unknownCommand: null,
    controller: null,
    noticeTimer: null,
    saveFailureNotified: false,
    askTask: null,
    profilesRevision: readProfilesRevision(),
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

  const currentState = (): SidebarState =>
    deriveSidebarState({
      conversation: session.conversation,
      profiles: session.profiles,
      draft: session.draft,
      streaming: session.streaming,
      notice: session.notice,
      unknownCommand: session.unknownCommand,
      streamingAnswer: session.streamingAnswer,
      streamingQuestion: session.streamingQuestion,
      images: imageIndex().images,
    });

  const win = (context.body.ownerDocument as Document)
    .defaultView as unknown as Window;
  /** 文档里的图片条目 + 尚未入文档的输入草稿条目与本轮流式中的条目。 */
  const imageIndex = () => ({
    images: {
      ...(session.document.images ?? {}),
      ...Object.fromEntries(
        [...session.draft.images, ...session.streamingImages].map((entry) => [
          entry.hash,
          entry,
        ]),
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
  });
  const composer = createComposer(composerRoot, {
    onDraft: (text: string) => {
      session.draft = withText(session.draft, text);
      session.unknownCommand = null;
      renderComposer();
    },
    onSend: () => {
      // send 内部只兜住请求阶段；这里兜住它自己抛出的异常，避免静默无响应。
      session.askTask = send().catch((error) => {
        logError(error);
        session.streaming = false;
        session.controller = null;
        setNotice("请求未能发出，详情见日志", "danger");
        render();
      });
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
    onOpenPreferences: () => openPreferencesPane(),
    addImageFiles: (files: File[]) => {
      void addDraftImages(files);
    },
    removeImage: (hash: string) => {
      session.draft = removeImage(session.draft, hash);
      render();
    },
    onRemoveSelection: () => {
      session.draft = withSelection(session.draft, null);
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
      acceptedCount: session.draft.images.length,
      win,
    });
    const saved: ImageEntry[] = [];
    for (const image of intake.images) {
      try {
        saved.push(await saveImage(image));
      } catch (error) {
        logError(error);
        intake.notices.push("图片保存失败，详情见日志");
      }
    }
    session.draft = addImages(session.draft, saved);
    const notice = noticeText(intake.notices);
    if (notice) {
      setNotice(notice, "warning");
    }
    render();
  }

  /**
   * 对话要用的全文：先用文档里已缓存的版本，没有才向阅读器提取一次并缓存；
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

  /** 输入草稿只影响输入区；对话区不受 draft 影响，每键不重建对话区。 */
  function renderComposer(): void {
    composer(currentState());
  }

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

  /** Zotero 更新 section 标题后可能替换 label 节点，因此每次标题变化都重挂监听。 */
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
      session.draft = emptyDraft();
      session.unknownCommand = null;
      session.streamingAnswer = { content: "", reasoning: "" };
      session.streamingQuestion = null;
      session.streamingImages = [];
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
        setNotice("没有可撤回的一轮", "info");
        render();
        return;
      }
      const images = retracted.draft.imageHashes
        .map((hash) => session.document.images?.[hash])
        .filter((entry): entry is ImageEntry => Boolean(entry));
      session.conversation = retracted.conversation;
      const selection = retracted.draft.selection;
      session.draft = fromRetracted(
        retracted.draft,
        images,
        selection
          ? await getPageText(readerPdfDocument(win), selection.pageNumbers)
          : {},
      );
      session.unknownCommand = null;
      session.streamingAnswer = { content: "", reasoning: "" };
      session.streamingQuestion = null;
      session.streamingImages = [];
      render();
      focusComposer();
      await persist();
    })();
  }

  /** 写回文档、按文档的活动指针重取当前对话、重渲染并落盘。 */
  function commitDocument(next: ConversationDocument): void {
    session.document = next;
    session.conversation =
      next.conversations.find(
        (item) => item.id === next.activeConversationId,
      ) ?? session.conversation;
    session.unknownCommand = null;
    session.streamingAnswer = { content: "", reasoning: "" };
    session.streamingQuestion = null;
    session.streamingImages = [];
    render();
    void persist();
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
    commitDocument(next);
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
    commitDocument(next);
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
    commitDocument(applied.document);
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
    commitDocument(next);
  }

  function restoreTrashed(conversationId: string): void {
    commitDocument(
      restoreConversation({
        document: session.document,
        conversationId,
      }),
    );
  }

  function purgeTrashed(conversationId: string): void {
    void purgeConversationAssets({
      attachmentKey: context.attachmentKey,
      document: session.document,
      conversationId,
    }).then((outcome) => commitDocument(outcome.document));
  }

  /** 清空全部对话后回到空对话；空对话首条提问前不落盘，所以这里只重渲染。 */
  function resetAfterClearAll(): void {
    const starting = resolveModel(session.profiles);
    session.document = emptyConversationDocument(context.libraryID);
    session.conversation = createConversationRecord({
      profileId: starting?.profile.id ?? "",
      modelId: starting?.model.id ?? "",
    });
    session.draft = emptyDraft();
    session.unknownCommand = null;
    session.streamingAnswer = { content: "", reasoning: "" };
    session.streamingQuestion = null;
    session.streamingImages = [];
    render();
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
    const command = parseSlashCommand(session.draft.text);
    if (command.kind === "unknown") {
      session.unknownCommand = command.command;
      render();
      return;
    }
    if (command.kind === "new") {
      session.draft = emptyDraft();
      session.unknownCommand = null;
      render();
      startNewConversation();
      return;
    }
    if (command.kind === "retry") {
      session.draft = emptyDraft();
      session.unknownCommand = null;
      render();
      retryLastTurn();
      return;
    }
    if (session.streaming) {
      return;
    }
    const text = session.draft.text.trim();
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

    const imageHashes = session.draft.images.map((entry) => entry.hash);
    const imageEntries = session.draft.images;
    const priorTurnImageHashes = session.conversation.turns.flatMap((turn) =>
      turn.kind === "question" ? turn.material.imageHashes : [],
    );
    const images = await loadImageRefs(imageIndex(), [
      ...priorTurnImageHashes,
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

    const controller = createAbortController(win);
    session.controller = controller;
    session.streaming = true;
    session.streamingAnswer = { content: "", reasoning: "" };
    session.streamingQuestion = null;
    const selection = session.draft.selection;
    session.streamingImages = imageEntries;
    session.draft = emptyDraft();
    session.unknownCommand = null;
    session.notice = null;
    render();

    try {
      const result = await ask({
        conversation: session.conversation,
        profile: resolvedModel.profile,
        model: resolvedModel.model,
        apiKey,
        question: text,
        pageTexts: selection?.pageTexts,
        transport: context.transport,
        attachment: {
          title: context.title,
          abstract: context.abstract,
          ...(fullText ? { fullText: fullText.text } : {}),
        },
        material: {
          ...(selection
            ? selectionQuestionMaterial(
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
        onQuestion: (question) => {
          session.streamingQuestion = question;
          render();
        },
        onUpdate: (progress) => {
          session.streamingAnswer = {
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
      const fullTextHash = result.question.material.fullTextHash;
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
      session.streamingAnswer = { content: "", reasoning: "" };
      session.streamingQuestion = null;
      session.streamingImages = [];
      if (session.conversation.turns.length) {
        await persist();
      }
      render();
    }
  }

  /**
   * 偏好面板保存配置或模型后重读 profiles.json：偏好面板与侧边栏是两套 DOM、没有共享事件，
   * 只能靠 pref 修订号通知已挂载的侧边栏；修订号只说明「有人写过盘」，
   * 所以重读后按当前对话的渲染输入过滤，无关改动不重渲染。
   */
  function reloadProfiles(): void {
    const before = renderSignatureOf(session.profiles);
    void readProfiles()
      .then((next) => {
        session.profiles = next;
        if (renderSignatureOf(next) === before) {
          return;
        }
        render();
      })
      .catch((error) => logError(error));
  }

  /**
   * 当前对话渲染出的全部模型相关输入：底行用的配置名 / 显示名、思考过程条与图片 chip
   * 依赖的模型能力都在内。只比对 id 会漏掉偏好面板里改显示名与能力的写盘。
   */
  function renderSignatureOf(profiles: ProfilesDocument): string {
    const resolved = resolveModel(
      profiles,
      session.conversation.currentProfileId,
      session.conversation.modelByProfile[
        session.conversation.currentProfileId
      ],
    );
    if (!resolved) {
      return "";
    }
    const { profile, model } = resolved;
    return JSON.stringify([
      profile.id,
      profile.name,
      model.id,
      model.displayName ?? "",
      model.modelName,
      model.showReasoning,
      model.multimodal,
    ]);
  }

  const onProfilesRevision = () => {
    const revision = readProfilesRevision();
    if (revision === session.profilesRevision) {
      return;
    }
    session.profilesRevision = revision;
    reloadProfiles();
  };

  render();

  if (stored.status === "corrupt") {
    setNotice("对话文件无法读取，已隔离旧文件并从空对话开始", "danger");
    render();
  }

  activations.set(context.body, {
    focusComposer,
    startNewConversation,
    openConversationList,
    setDraftSelection: (selection) => {
      session.draft = withSelection(session.draft, selection);
      render();
    },
  });
  sidebarResets.add(resetAfterClearAll);

  syncHeaderAnchor();

  const profilesObserver = Zotero.Prefs.registerObserver(
    `${addon.data.config.prefsPrefix}.profilesRevision`,
    onProfilesRevision,
    true,
  );

  return {
    dispose() {
      session.controller?.abort();
      if (session.noticeTimer) {
        clearTimeout(session.noticeTimer);
      }
      activations.delete(context.body);
      sidebarResets.delete(resetAfterClearAll);
      headerAnchor?.removeEventListener("click", onHeaderClick);
      Zotero.Prefs.unregisterObserver(profilesObserver);
      conversationList.close();
      modelMenu.close();
      thread.dispose();
      // 被更新的一次挂载接管后，旧 handle 不得再动共享容器。
      if (threadRoot.dataset.zahMount === mountId) {
        threadRoot.replaceChildren();
        composerRoot.replaceChildren();
      }
    },
  };
}
