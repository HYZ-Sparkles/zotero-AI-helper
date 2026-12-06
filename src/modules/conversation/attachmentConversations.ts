import { createAbortController } from "../../utils/abort";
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
  intakeImages,
  noticeText as composeNoticeText,
} from "../images/process";
import { loadImageRefs, saveImage } from "../images/store";
import {
  cacheFullText,
  conversationFullText,
  extractFullText,
  registerFullTextReference,
  type FullTextMaterial,
} from "../materials/fullTextCache";
import { selectionQuestionMaterial } from "../materials/materials";
import { getPageText, type PdfDocumentLike } from "../materials/pageText";
import {
  KEY_DECRYPT_SUMMARY,
  logError,
  logKeyDecryptFailure,
} from "../pipeline/errors";
import type { Transport } from "../pipeline/transport";
import { resolveModel } from "../profiles/resolve";
import type { ProfilesDocument } from "../profiles/schema";
import { decryptKey } from "../profiles/secrets";
import {
  readLastProfileId,
  readProfiles,
  readProfilesRevision,
  writeLastProfileId,
} from "../profiles/store";
import { attachmentDebugMetadata } from "./attachmentKey";
import type {
  Conversation,
  ConversationDocument,
  ImageEntry,
  QuestionTurn,
} from "./schema";
import {
  addImageRefs,
  applyAiTitle,
  ask as askModel,
  newConversation as startNewConversation,
  rename as applyRename,
  retractLastTurn,
  setCarryFullText as applyCarryFullText,
  switchActive,
  trashConversation,
} from "./service";
import {
  createConversationRecord,
  emptyConversationDocument,
  loadConversationDocument,
  writeConversationDocument,
} from "./store";
import {
  purgeConversationAssets,
  restoreConversation,
  trashedConversations,
  type TrashEntry,
} from "./trash";

const SCANNED_FULL_TEXT_NOTICE =
  "扫描版 PDF 没有可提取的文字，可截图后作为图片提问";

const CORRUPT_NOTICE = "对话文件无法读取，已隔离旧文件并从空对话开始";

export type NoticeKind = "info" | "warning" | "danger";

/** 通知只有状态；4 秒计时器在侧边栏。 */
export interface Notice {
  text: string;
  kind: NoticeKind;
}

/** 一次状态变化影响到的渲染输入，可组合；侧边栏据此决定调哪个渲染器。 */
export type ChangeMark = "conversation" | "draft" | "profiles" | "notice";

export interface AttachmentConversationsOptions {
  attachmentKey: string;
  libraryID: number;
  title: string;
  abstract: string;
  transport?: Transport;
  /** 图片解码 canvas 与 AbortController 的作用域。 */
  window(): Window | null;
  /** 阅读器 PDF 文档对象：划选回填页文本、提取全文。 */
  pdfDocument(): PdfDocumentLike | null;
}

export interface AttachmentConversationsState {
  conversation: Conversation;
  profiles: ProfilesDocument;
  draft: Draft;
  streaming: boolean;
  notice: Notice | null;
  unknownCommand: string | null;
  /** 流式期间尚未落回对话的正文与思考过程。 */
  streamingAnswer: { content: string; reasoning: string };
  /** 流式期间已发出、尚未落回对话的提问；排在 streamingAnswer 之前。 */
  streamingQuestion: QuestionTurn | null;
  /** 已落盘的图片条目，与输入草稿、流式中的条目合并后的索引。 */
  images: Record<string, ImageEntry>;
}

export interface ConversationsOverview {
  items: Array<{
    id: string;
    title: string;
    updatedAt: number;
    current: boolean;
    trashable: boolean;
  }>;
  trashCount: number;
  trash: TrashEntry[];
}

export interface AttachmentConversations {
  state(): AttachmentConversationsState;
  overview(): ConversationsOverview;
  subscribe(listener: (marks: ChangeMark[]) => void): () => void;
  dispose(): void;

  ask(): Promise<void>;
  stop(): void;
  newConversation(): Promise<void>;
  retry(): Promise<void>;
  switchTo(conversationId: string): Promise<void>;
  rename(conversationId: string, title: string): Promise<void>;
  trash(conversationId: string): Promise<void>;
  restore(conversationId: string): Promise<void>;
  purge(conversationId: string): Promise<void>;
  setCarryFullText(next: boolean): Promise<void>;
  selectModel(selection: { profileId: string; modelId: string }): Promise<void>;

  setDraftText(text: string): void;
  setDraftSelection(selection: Selection | null): void;
  addDraftImages(files: File[]): Promise<void>;
  removeDraftImage(hash: string): void;

  profilesChanged(): void;
  dismissNotice(): void;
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

const sidebarResets = new Set<() => void>();

/** 清空全部对话后让已打开的 handle 丢掉旧文档，否则下一次写盘会把已删对话写回。 */
export function resetSidebarsAfterClearAll(): void {
  for (const reset of sidebarResets) {
    reset();
  }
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
 * 打开一份 PDF 附件的全部对话：读回文档与配置、取回调试元数据，
 * 之后由返回的 handle 独占这份 PDF 附件的状态与编排。
 */
export async function openAttachmentConversations(
  options: AttachmentConversationsOptions,
): Promise<AttachmentConversations> {
  const stored = await loadConversationDocument(options.attachmentKey);
  const debugMetadata = await attachmentDebugMetadata(
    options.attachmentKey,
    options.libraryID,
  );
  const storedDocument =
    stored.document ?? emptyConversationDocument(options.libraryID);

  let profiles = await readProfiles();
  const resolved = resolveModel(profiles);
  let document =
    storedDocument.activeConversationId &&
    storedDocument.conversations.length > 0
      ? switchActive({
          document: storedDocument,
          profiles,
          conversationId: storedDocument.activeConversationId,
          lastProfileId: lastProfileIdPref(),
        })
      : storedDocument;
  let conversation = activeConversationOf(
    document,
    resolved?.profile.id ?? "",
    resolved?.model.id ?? "",
  );
  let draft = emptyDraft();
  let streaming = false;
  let streamingAnswer = { content: "", reasoning: "" };
  let streamingQuestion: QuestionTurn | null = null;
  let streamingImages: ImageEntry[] = [];
  let notice: Notice | null = null;
  let unknownCommand: string | null = null;
  let controller: AbortController | null = null;
  let saveFailureNotified = false;
  let askTask: Promise<void> | null = null;
  let profilesRevision = readProfilesRevision();
  let disposed = false;

  const listeners = new Set<(marks: ChangeMark[]) => void>();

  function emit(marks: ChangeMark[]): void {
    if (disposed) {
      return;
    }
    for (const listener of [...listeners]) {
      listener(marks);
    }
  }

  function setNotice(text: string, kind: NoticeKind): void {
    notice = { text, kind };
    emit(["notice"]);
  }

  function imageIndex(): { images: Record<string, ImageEntry> } {
    return {
      images: {
        ...(document.images ?? {}),
        ...Object.fromEntries(
          [...draft.images, ...streamingImages].map((entry) => [
            entry.hash,
            entry,
          ]),
        ),
      },
    };
  }

  function state(): AttachmentConversationsState {
    return {
      conversation,
      profiles,
      draft,
      streaming,
      notice,
      unknownCommand,
      streamingAnswer,
      streamingQuestion,
      images: imageIndex().images,
    };
  }

  function overview(): ConversationsOverview {
    return {
      items: document.conversations
        .filter((item) => !item.deletedAt)
        .sort((left, right) => right.updatedAt - left.updatedAt)
        .map((item) => ({
          id: item.id,
          title: item.title,
          updatedAt: item.updatedAt,
          current: item.id === conversation.id,
          trashable: true,
        })),
      trashCount: document.conversations.filter((item) => item.deletedAt)
        .length,
      trash: trashedConversations(document),
    };
  }

  async function persist(): Promise<void> {
    const conversations = document.conversations
      .filter((item) => item.id !== conversation.id)
      .concat(conversation)
      .filter((item) => item.turns.length > 0);
    const next: ConversationDocument = {
      ...document,
      ...debugMetadata,
      activeConversationId: conversation.id,
      conversations,
    };
    document = next;
    try {
      await writeConversationDocument(options.attachmentKey, next);
    } catch (error) {
      logError(error);
      if (!saveFailureNotified) {
        saveFailureNotified = true;
        setNotice("对话保存失败，详情见日志", "danger");
      }
    }
  }

  /** 写回文档、按文档的活动指针重取当前对话、重渲染并落盘。 */
  async function commitDocument(next: ConversationDocument): Promise<void> {
    document = next;
    conversation =
      next.conversations.find(
        (item) => item.id === next.activeConversationId,
      ) ?? conversation;
    unknownCommand = null;
    streamingAnswer = { content: "", reasoning: "" };
    streamingQuestion = null;
    streamingImages = [];
    emit(["conversation"]);
    await persist();
  }

  /**
   * 对话要用的全文：先用文档里已缓存的版本，没有才向阅读器提取一次并缓存；
   * 扫描版或无文本层返回 null，由调用方拒绝打开开关。
   */
  async function resolveFullText(): Promise<FullTextMaterial | null> {
    const cached = conversationFullText(document, conversation);
    if (cached) {
      return cached;
    }
    const extracted = await extractFullText(options.pdfDocument());
    if (!extracted) {
      return null;
    }
    Zotero.debug("zotero-ai-helper: 整篇全文提取");
    document = cacheFullText(document, extracted);
    return extracted;
  }

  async function setCarryFullText(next: boolean): Promise<void> {
    const fullText = next ? await resolveFullText() : null;
    if (next && !fullText) {
      setNotice(SCANNED_FULL_TEXT_NOTICE, "warning");
      return;
    }
    const applied = applyCarryFullText({
      document,
      conversation,
      carryFullText: next,
      ...(fullText ? { fullText } : {}),
    });
    document = applied.document;
    conversation = applied.conversation;
    emit(["conversation"]);
    await persist();
  }

  async function selectModel(selection: {
    profileId: string;
    modelId: string;
  }): Promise<void> {
    conversation = {
      ...conversation,
      currentProfileId: selection.profileId,
      modelByProfile: {
        ...conversation.modelByProfile,
        [selection.profileId]: selection.modelId,
      },
    };
    writeLastProfileId(selection.profileId);
    emit(["conversation"]);
    await persist();
  }

  async function settleAiTitle(
    conversationId: string,
    content: string | null,
  ): Promise<void> {
    const applied = applyAiTitle({
      document,
      conversationId,
      content: content ?? "",
    });
    if (!applied) {
      return;
    }
    await commitDocument(applied.document);
  }

  async function newConversation(): Promise<void> {
    if (streaming && controller) {
      controller.abort();
      await askTask;
    }
    const starting = resolveModel(profiles);
    const result = startNewConversation({
      document,
      conversation,
      profileId: starting?.profile.id ?? "",
      modelId: starting?.model.id ?? "",
    });
    if (!result.created) {
      return;
    }
    document = result.document;
    conversation = result.conversation;
    draft = emptyDraft();
    unknownCommand = null;
    streamingAnswer = { content: "", reasoning: "" };
    streamingQuestion = null;
    streamingImages = [];
    emit(["conversation"]);
  }

  /**
   * `/retry`：撤回最后一轮并把可见材料回填输入区，只回填、不自动发送；
   * 没有可撤回的一轮时内联提示，不发请求也不改对话。
   */
  async function retry(): Promise<void> {
    if (streaming && controller) {
      controller.abort();
      await askTask;
    }
    const retracted = retractLastTurn({ conversation });
    if (!retracted.draft) {
      setNotice("没有可撤回的一轮", "info");
      return;
    }
    const images = retracted.draft.imageHashes
      .map((hash) => document.images?.[hash])
      .filter((entry): entry is ImageEntry => Boolean(entry));
    conversation = retracted.conversation;
    const selection = retracted.draft.selection;
    draft = fromRetracted(
      retracted.draft,
      images,
      selection
        ? await getPageText(options.pdfDocument(), selection.pageNumbers)
        : {},
    );
    unknownCommand = null;
    streamingAnswer = { content: "", reasoning: "" };
    streamingQuestion = null;
    streamingImages = [];
    emit(["conversation"]);
    await persist();
  }

  async function switchTo(conversationId: string): Promise<void> {
    const next = switchActive({
      document,
      profiles,
      conversationId,
      lastProfileId: lastProfileIdPref(),
    });
    if (next === document) {
      return;
    }
    await commitDocument(next);
  }

  async function rename(conversationId: string, title: string): Promise<void> {
    const next = applyRename({ document, conversationId, title });
    if (next === document) {
      return;
    }
    await commitDocument(next);
  }

  async function trash(conversationId: string): Promise<void> {
    const starting = resolveModel(profiles);
    const next = trashConversation({
      document,
      conversationId,
      profileId: starting?.profile.id ?? "",
      modelId: starting?.model.id ?? "",
    });
    if (next === document) {
      return;
    }
    await commitDocument(next);
  }

  async function restore(conversationId: string): Promise<void> {
    await commitDocument(restoreConversation({ document, conversationId }));
  }

  async function purge(conversationId: string): Promise<void> {
    const outcome = await purgeConversationAssets({
      attachmentKey: options.attachmentKey,
      document,
      conversationId,
    });
    await commitDocument(outcome.document);
  }

  /** 清空全部对话后回到空对话；空对话首条提问前不落盘，所以这里不写盘。 */
  function resetAfterClearAll(): void {
    const starting = resolveModel(profiles);
    document = emptyConversationDocument(options.libraryID);
    conversation = createConversationRecord({
      profileId: starting?.profile.id ?? "",
      modelId: starting?.model.id ?? "",
    });
    draft = emptyDraft();
    unknownCommand = null;
    streamingAnswer = { content: "", reasoning: "" };
    streamingQuestion = null;
    streamingImages = [];
    emit(["conversation"]);
  }

  async function addDraftImages(files: File[]): Promise<void> {
    const win = options.window();
    if (!win) {
      setNotice("图片未能读取，详情见日志", "danger");
      return;
    }
    const multimodal =
      resolveModel(
        profiles,
        conversation.currentProfileId,
        conversation.modelByProfile[conversation.currentProfileId],
      )?.model.multimodal === true;
    const intake = await intakeImages({
      files,
      multimodal,
      acceptedCount: draft.images.length,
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
    draft = addImages(draft, saved);
    const rejected = composeNoticeText(intake.notices);
    if (rejected) {
      setNotice(rejected, "warning");
    }
    emit(["draft"]);
  }

  function setDraftText(text: string): void {
    draft = withText(draft, text);
    unknownCommand = null;
    emit(["draft"]);
  }

  function setDraftSelection(selection: Selection | null): void {
    draft = withSelection(draft, selection);
    emit(["draft"]);
  }

  function removeDraftImage(hash: string): void {
    draft = removeImage(draft, hash);
    emit(["draft"]);
  }

  function stop(): void {
    controller?.abort();
  }

  async function runSend(): Promise<void> {
    const command = parseSlashCommand(draft.text);
    if (command.kind === "unknown") {
      unknownCommand = command.command;
      emit(["conversation"]);
      return;
    }
    if (command.kind === "new") {
      draft = emptyDraft();
      unknownCommand = null;
      emit(["conversation"]);
      void newConversation();
      return;
    }
    if (command.kind === "retry") {
      draft = emptyDraft();
      unknownCommand = null;
      emit(["conversation"]);
      void retry();
      return;
    }
    if (streaming) {
      return;
    }
    const text = draft.text.trim();
    if (!text) {
      return;
    }
    const resolvedModel = resolveModel(
      profiles,
      conversation.currentProfileId,
      conversation.modelByProfile[conversation.currentProfileId],
    );
    if (!resolvedModel) {
      setNotice("尚未配置模型 · 打开偏好设置", "warning");
      return;
    }
    let apiKey: string;
    try {
      apiKey = await decryptKey(resolvedModel.profile.keyCipher);
    } catch (error) {
      logKeyDecryptFailure(error);
      setNotice(KEY_DECRYPT_SUMMARY, "danger");
      return;
    }
    if (!apiKey.trim()) {
      setNotice("请先在偏好设置中填写测试密钥", "warning");
      return;
    }

    const imageHashes = draft.images.map((entry) => entry.hash);
    const imageEntries = draft.images;
    const priorTurnImageHashes = conversation.turns.flatMap((turn) =>
      turn.kind === "question" ? turn.material.imageHashes : [],
    );
    const images = await loadImageRefs(imageIndex(), [
      ...priorTurnImageHashes,
      ...imageHashes,
    ]);
    const fullText = conversation.carryFullText
      ? await resolveFullText()
      : null;
    if (conversation.carryFullText && !fullText) {
      setNotice(SCANNED_FULL_TEXT_NOTICE, "warning");
      return;
    }

    const sending = createAbortController(options.window());
    controller = sending;
    streaming = true;
    streamingAnswer = { content: "", reasoning: "" };
    streamingQuestion = null;
    const selection = draft.selection;
    streamingImages = imageEntries;
    draft = emptyDraft();
    unknownCommand = null;
    notice = null;
    emit(["conversation"]);

    try {
      const result = await askModel({
        conversation,
        profile: resolvedModel.profile,
        model: resolvedModel.model,
        apiKey,
        question: text,
        pageTexts: selection?.pageTexts,
        transport: options.transport,
        attachment: {
          title: options.title,
          abstract: options.abstract,
          ...(fullText ? { fullText: fullText.text } : {}),
        },
        material: {
          ...(selection
            ? selectionQuestionMaterial(selection, conversation.carryFullText)
            : {}),
          imageHashes,
          carryFullText: conversation.carryFullText,
          ...(fullText ? { fullTextHash: fullText.hash } : {}),
        },
        images,
        signal: sending.signal,
        onQuestion: (question) => {
          streamingQuestion = question;
          emit(["conversation"]);
        },
        onUpdate: (progress) => {
          streamingAnswer = {
            content: progress.content,
            reasoning: progress.reasoning,
          };
          emit(["conversation"]);
        },
      });
      conversation = result.conversation;
      if (result.titleTask) {
        void result.titleTask.then((content) =>
          settleAiTitle(result.conversation.id, content),
        );
      }
      const fullTextHash = result.question.material.fullTextHash;
      if (fullTextHash) {
        document = registerFullTextReference(document, fullTextHash);
      }
      if (imageEntries.length) {
        const added = addImageRefs({ document, entries: imageEntries });
        document = added.document;
      }
    } catch {
      setNotice("请求未能发出，详情见日志", "danger");
    } finally {
      streaming = false;
      controller = null;
      streamingAnswer = { content: "", reasoning: "" };
      streamingQuestion = null;
      streamingImages = [];
      if (conversation.turns.length) {
        await persist();
      }
      emit(["conversation"]);
    }
  }

  /** 请求阶段之外的异常也要落成一次可见的失败，否则输入区静默无响应。 */
  function ask(): Promise<void> {
    const task = runSend().catch((error) => {
      logError(error);
      streaming = false;
      controller = null;
      setNotice("请求未能发出，详情见日志", "danger");
      emit(["conversation"]);
    });
    askTask = task;
    return task;
  }

  /**
   * 偏好面板与侧边栏是两套 DOM、没有共享事件，只能靠 pref 修订号通知已挂载的
   * handle；修订号只说明「有人写过盘」，无关改动是否重渲染由侧边栏按渲染输入过滤。
   */
  function profilesChanged(): void {
    const revision = readProfilesRevision();
    if (revision === profilesRevision) {
      return;
    }
    profilesRevision = revision;
    void readProfiles()
      .then((next) => {
        profiles = next;
        emit(["profiles"]);
      })
      .catch((error) => logError(error));
  }

  function dismissNotice(): void {
    if (!notice) {
      return;
    }
    notice = null;
    emit(["notice"]);
  }

  sidebarResets.add(resetAfterClearAll);
  if (stored.status === "corrupt") {
    notice = { text: CORRUPT_NOTICE, kind: "danger" };
  }

  return {
    state,
    overview,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      disposed = true;
      controller?.abort();
      listeners.clear();
      sidebarResets.delete(resetAfterClearAll);
    },
    ask,
    stop,
    newConversation,
    retry,
    switchTo,
    rename,
    trash,
    restore,
    purge,
    setCarryFullText,
    selectModel,
    setDraftText,
    setDraftSelection,
    addDraftImages,
    removeDraftImage,
    profilesChanged,
    dismissNotice,
  };
}
