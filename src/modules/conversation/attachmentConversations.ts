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
  describeError,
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
  AnswerTurn,
  Conversation,
  ConversationDocument,
  FullTextEntry,
  ImageEntry,
} from "./schema";
import {
  addImageRefs,
  applyAiTitle,
  applyAnswerProgress,
  ask as askModel,
  beginTurn,
  newConversation as startNewConversation,
  projectForPersist,
  removeLastTurn,
  rename as applyRename,
  setCarryFullText as applyCarryFullText,
  switchActive,
  trashConversation,
  type AskProgress,
  type RemoveLastTurnResult,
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
  /** 文档里活动指针指向的那一条；流式中的回答也在它里面。 */
  conversation: Conversation;
  profiles: ProfilesDocument;
  draft: Draft;
  notice: Notice | null;
  unknownCommand: string | null;
  /** 已落盘的图片条目，与输入草稿里的条目合并后的索引。 */
  images: Record<string, ImageEntry>;
  /** 文档里已缓存的全文，按全文指纹索引：轮次只存指纹，正文由它取回。 */
  fullTexts: Record<string, FullTextEntry>;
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

/** 活动指针必须指向文档里的一条；空文档或指针悬空时补一条空对话，它不落盘。 */
function ensureActiveConversation(
  document: ConversationDocument,
  profileId: string,
  modelId: string,
): ConversationDocument {
  const active = document.conversations.find(
    (conversation) => conversation.id === document.activeConversationId,
  );
  if (active) {
    return document;
  }
  const created = createConversationRecord({ profileId, modelId });
  return {
    ...document,
    activeConversationId: created.id,
    conversations: [...document.conversations, created],
  };
}

/** 流式中一轮的定位信息：delta 与终态都按这组 id 落回它自己的对话。 */
interface InFlightTurn {
  conversationId: string;
  answerId: string;
  controller: AbortController;
}

/** 一个字都没收到的失败：正文与思考过程都为空，且不是用户停止（用户停止没有 `errorText`）。 */
function receivedNothing(answer: AnswerTurn): boolean {
  return (
    answer.errorText !== undefined && answer.content === "" && !answer.reasoning
  );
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
  let document = ensureActiveConversation(
    storedDocument.activeConversationId &&
      storedDocument.conversations.length > 0
      ? switchActive({
          document: storedDocument,
          profiles,
          conversationId: storedDocument.activeConversationId,
          lastProfileId: lastProfileIdPref(),
        })
      : storedDocument,
    resolved?.profile.id ?? "",
    resolved?.model.id ?? "",
  );
  let draft = emptyDraft();
  let inFlight: InFlightTurn | null = null;
  let notice: Notice | null = null;
  let unknownCommand: string | null = null;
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

  /** 当前对话是文档的派生视图：活动指针指向的那一条。 */
  function activeConversation(): Conversation {
    const active = document.conversations.find(
      (item) => item.id === document.activeConversationId,
    );
    if (!active) {
      throw new Error("活动指针没有指向任何对话");
    }
    return active;
  }

  /** 任何对话变化立即写回文档，不留与文档并列的第二份。 */
  function replaceConversation(next: Conversation): void {
    const known = document.conversations.some((item) => item.id === next.id);
    document = {
      ...document,
      conversations: known
        ? document.conversations.map((item) =>
            item.id === next.id ? next : item,
          )
        : [...document.conversations, next],
    };
  }

  function conversationById(conversationId: string): Conversation | null {
    return (
      document.conversations.find((item) => item.id === conversationId) ?? null
    );
  }

  function imageIndex(): { images: Record<string, ImageEntry> } {
    return {
      images: {
        ...(document.images ?? {}),
        ...Object.fromEntries(draft.images.map((entry) => [entry.hash, entry])),
      },
    };
  }

  function state(): AttachmentConversationsState {
    return {
      conversation: activeConversation(),
      profiles,
      draft,
      notice,
      unknownCommand,
      images: imageIndex().images,
      fullTexts: document.fullTexts ?? {},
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
          current: item.id === document.activeConversationId,
          trashable: true,
        })),
      trashCount: document.conversations.filter((item) => item.deletedAt)
        .length,
      trash: trashedConversations(document),
    };
  }

  /**
   * 落盘只在触发时写：合并调试元数据后按落盘投影写当前文档，
   * 流式中的回答投影成 `stopped`，空对话不进落盘的对话列表（全文与图片缓存照旧写入）。
   */
  async function persist(): Promise<void> {
    const projected = projectForPersist({ ...document, ...debugMetadata });
    try {
      await writeConversationDocument(options.attachmentKey, projected);
    } catch (error) {
      logError(error);
      if (!saveFailureNotified) {
        saveFailureNotified = true;
        setNotice("对话保存失败，详情见日志", "danger");
      }
    }
  }

  /** 写回文档、重渲染并落盘；流式中的一轮不受影响，它按自己的 id 落回。 */
  async function commitDocument(next: ConversationDocument): Promise<void> {
    document = next;
    unknownCommand = null;
    emit(["conversation"]);
    await persist();
  }

  /**
   * 对话要用的全文：先用文档里已缓存的版本，没有才向阅读器提取一次并缓存；
   * 扫描版或无文本层返回 null，由调用方拒绝打开开关。
   */
  async function resolveFullText(): Promise<FullTextMaterial | null> {
    const cached = conversationFullText(document, activeConversation());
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
      conversation: activeConversation(),
      carryFullText: next,
      ...(fullText ? { fullText } : {}),
    });
    document = applied.document;
    emit(["conversation"]);
    await persist();
  }

  async function selectModel(selection: {
    profileId: string;
    modelId: string;
  }): Promise<void> {
    const conversation = activeConversation();
    replaceConversation({
      ...conversation,
      currentProfileId: selection.profileId,
      modelByProfile: {
        ...conversation.modelByProfile,
        [selection.profileId]: selection.modelId,
      },
    });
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
    await stopInFlight();
    dismissNotice();
    const starting = resolveModel(profiles);
    const result = startNewConversation({
      document,
      conversation: activeConversation(),
      profileId: starting?.profile.id ?? "",
      modelId: starting?.model.id ?? "",
    });
    if (!result.created) {
      return;
    }
    document = result.document;
    draft = emptyDraft();
    unknownCommand = null;
    emit(["conversation"]);
  }

  /**
   * 移除末轮后把材料退回输入草稿：图片条目取自释放前的文档，选中文字按所在页重取页文本。
   * 引用归零的图片不在这里删文件：条目已退回输入草稿、重发还要靠它，
   * 无引用的文件交给彻底删除与清空全部的清理路径。
   */
  async function refillDraft(
    removed: RemoveLastTurnResult,
    previous: ConversationDocument,
  ): Promise<void> {
    if (!removed.draft) {
      return;
    }
    const images = removed.draft.imageHashes
      .map((hash) => previous.images?.[hash])
      .filter((entry): entry is ImageEntry => Boolean(entry));
    const selection = removed.draft.selection;
    draft = fromRetracted(
      removed.draft,
      images,
      selection
        ? await getPageText(options.pdfDocument(), selection.pageNumbers)
        : {},
    );
    document = removed.document;
    replaceConversation(removed.conversation);
    unknownCommand = null;
  }

  /**
   * `/retry`：移除最后一轮并把可见材料回填输入区，只回填、不自动发送；
   * 没有可移除的一轮时内联提示，不发请求也不改对话。
   */
  async function retry(): Promise<void> {
    await stopInFlight();
    const previous = document;
    const removed = removeLastTurn({
      document: previous,
      conversation: activeConversation(),
    });
    if (!removed.draft) {
      setNotice("没有可撤回的一轮", "info");
      return;
    }
    await refillDraft(removed, previous);
    emit(["conversation"]);
    await persist();
  }

  /**
   * 一个字都没收到的失败不成一轮：末轮移除、材料退回输入草稿、释放这次提问登记的引用，
   * 并以不自动消失的 danger 通知说明原因。落盘由 `runSend` 的 finally 统一做一次。
   */
  async function discardEmptyTurn(
    turn: InFlightTurn,
    noticeText: string,
  ): Promise<void> {
    const target = conversationById(turn.conversationId);
    if (!target) {
      return;
    }
    const previous = document;
    const removed = removeLastTurn({
      document: previous,
      conversation: target,
    });
    if (!removed.draft) {
      return;
    }
    await refillDraft(removed, previous);
    // 对话与输入草稿都变了：先推一次，别让「通知已出、对话区还没重绘」成为可见窗口。
    emit(["conversation"]);
    setNotice(noticeText, "danger");
  }

  /** `askModel` 抛错时用：这条在飞回答一个字都没收到，`errorText` 由这条路径补上。 */
  function answerStillEmpty(turn: InFlightTurn): boolean {
    const target = conversationById(turn.conversationId);
    const answer = target?.turns.find((item) => item.id === turn.answerId);
    return (
      answer?.kind === "answer" && answer.content === "" && !answer.reasoning
    );
  }

  async function switchTo(conversationId: string): Promise<void> {
    dismissNotice();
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
    if (inFlight?.conversationId === conversationId) {
      await stopInFlight();
    }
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
    document = ensureActiveConversation(
      emptyConversationDocument(options.libraryID),
      starting?.profile.id ?? "",
      starting?.model.id ?? "",
    );
    draft = emptyDraft();
    unknownCommand = null;
    emit(["conversation"]);
  }

  async function addDraftImages(files: File[]): Promise<void> {
    const win = options.window();
    if (!win) {
      setNotice("图片未能读取，详情见日志", "danger");
      return;
    }
    const conversation = activeConversation();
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
    inFlight?.controller.abort();
  }

  /** 流式中先停止并等它落盘，再做转移，与 `/new`、`/retry` 一致。 */
  async function stopInFlight(): Promise<void> {
    if (!inFlight) {
      return;
    }
    inFlight.controller.abort();
    await askTask;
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
    if (inFlight) {
      return;
    }
    const text = draft.text.trim();
    if (!text) {
      return;
    }
    const conversation = activeConversation();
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

    const imageEntries = draft.images;
    const imageHashes = imageEntries.map((entry) => entry.hash);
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

    const selection = draft.selection;
    const begun = beginTurn({
      conversation,
      text,
      material: {
        ...(selection
          ? selectionQuestionMaterial(selection, conversation.carryFullText)
          : {}),
        imageHashes,
        carryFullText: conversation.carryFullText,
        ...(fullText ? { fullTextHash: fullText.hash } : {}),
      },
      profile: resolvedModel.profile,
      model: resolvedModel.model,
    });
    replaceConversation(begun.conversation);
    const fullTextHash = begun.question.material.fullTextHash;
    if (fullTextHash) {
      document = registerFullTextReference(document, fullTextHash);
    }
    if (imageEntries.length) {
      document = addImageRefs({ document, entries: imageEntries }).document;
    }

    const sending = createAbortController(options.window());
    const turn: InFlightTurn = {
      conversationId: begun.conversation.id,
      answerId: begun.answer.id,
      controller: sending,
    };
    inFlight = turn;
    draft = emptyDraft();
    unknownCommand = null;
    dismissNotice();
    emit(["conversation"]);

    try {
      const result = await askModel({
        conversation: begun.conversation,
        profile: resolvedModel.profile,
        model: resolvedModel.model,
        apiKey,
        pageTexts: selection?.pageTexts,
        transport: options.transport,
        attachment: {
          title: options.title,
          abstract: options.abstract,
          ...(fullText ? { fullText: fullText.text } : {}),
        },
        images,
        signal: sending.signal,
        onUpdate: (progress) => {
          applyProgressTo(turn, progress);
        },
      });
      if (receivedNothing(result.answer)) {
        await discardEmptyTurn(
          turn,
          `请求未完成：${result.answer.errorText ?? ""}`,
        );
      } else {
        settleInDocument(turn, result.answer);
        if (result.titleTask) {
          void result.titleTask.then((content) =>
            settleAiTitle(turn.conversationId, content),
          );
        }
      }
    } catch (error) {
      logError(error);
      if (answerStillEmpty(turn)) {
        await discardEmptyTurn(
          turn,
          `请求未能发出：${describeError(error).summary}`,
        );
      } else {
        setNotice("请求未能发出，详情见日志", "danger");
      }
    } finally {
      inFlight = null;
      await persist();
      emit(["conversation"]);
    }
  }

  /** 流式 delta 按在飞一轮的 id 定位：切到别的对话时回答仍落回它自己的对话。 */
  function applyProgressTo(turn: InFlightTurn, progress: AskProgress): void {
    const target = conversationById(turn.conversationId);
    if (!target) {
      return;
    }
    replaceConversation(
      applyAnswerProgress({
        conversation: target,
        conversationId: turn.conversationId,
        answerId: turn.answerId,
        progress,
      }),
    );
    emit(["conversation"]);
  }

  /** 终态同样按 id 落回：流式中的改名 / 改模型以文档为准，不被这一轮覆盖。 */
  function settleInDocument(turn: InFlightTurn, answer: AnswerTurn): void {
    const target = conversationById(turn.conversationId);
    if (!target) {
      return;
    }
    replaceConversation({
      ...target,
      turns: target.turns.map((item) =>
        item.id === turn.answerId ? answer : item,
      ),
    });
  }

  /** 请求阶段之外的异常也要落成一次可见的失败，否则输入区静默无响应。 */
  function ask(): Promise<void> {
    const task = runSend().catch((error) => {
      logError(error);
      inFlight = null;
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
      inFlight?.controller.abort();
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
