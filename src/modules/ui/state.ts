import type {
  AnswerStatus,
  AnswerTurn,
  Conversation,
  FullTextEntry,
  ImageEntry,
  QuestionTurn,
  Turn,
} from "../conversation/schema";
import type {
  AttachmentConversationsState,
  Notice,
  NoticeKind,
} from "../conversation/attachmentConversations";
import type { Draft } from "../draft/draft";
import type { ProfilesDocument } from "../profiles/schema";
import { resolveModel } from "../profiles/resolve";

export type { Notice, NoticeKind };

export interface SelectionChip {
  text: string;
  pageNumbers: number[];
}

export interface ImageChip {
  hash: string;
  byteLength: number;
  /** false 表示当前模型非多模态，缩略图显示「未发送」遮罩。 */
  sent: boolean;
}

export interface ReasoningView {
  text: string;
  state: "streaming" | "done" | "stopped";
}

/** 该轮注入 system 的全文原文；`hash` 是全文指纹，正文由它从全文缓存取回。 */
export interface FullTextView {
  hash: string;
  text: string;
}

export type TurnView =
  | {
      kind: "question";
      id: string;
      text: string;
      images: ImageChip[];
    }
  | {
      kind: "answer";
      id: string;
      content: string;
      status: AnswerStatus;
      errorText: string | null;
      reasoning: ReasoningView | null;
      /** 材料属于这一轮的回答：取紧邻它前面那一轮提问的提问材料。 */
      selection: SelectionChip | null;
      carryFullText: boolean;
      /** 全文缓存里取不到（指纹指向的条目已被释放）时为 null，不渲染这个条。 */
      fullText: FullTextView | null;
    };

export interface ModelChoice {
  profileId: string;
  profileName: string;
  modelId: string;
  modelName: string;
  showReasoning: boolean;
  /** 决定输入草稿与先前的图片能否发送；非多模态模型下图片标为未发送。 */
  multimodal: boolean;
}

export interface UsageStatus {
  hasUsage: boolean;
  cachedPercent: number | null;
  contextPercent: number | null;
  tokensText: string;
}

export interface ComposerState {
  draft: Draft;
  streaming: boolean;
  sendEnabled: boolean;
  unknownCommand: string | null;
}

export interface SidebarState {
  conversation: { id: string; title: string; carryFullText: boolean };
  turns: TurnView[];
  composer: ComposerState;
  models: { current: ModelChoice | null; configured: boolean };
  notice: Notice | null;
  usage: UsageStatus;
  needsProfileSetup: boolean;
}

function questionView(
  turn: QuestionTurn,
  multimodal: boolean,
  images: Record<string, ImageEntry>,
): TurnView {
  return {
    kind: "question",
    id: turn.id,
    text: turn.text,
    images: turn.material.imageHashes.map((hash) => ({
      hash,
      byteLength: images[hash]?.byteLength ?? 0,
      sent: multimodal,
    })),
  };
}

function reasoningState(status: AnswerStatus): ReasoningView["state"] {
  if (status === "streaming") {
    return "streaming";
  }
  return status === "stopped" ? "stopped" : "done";
}

function selectionChip(turn: QuestionTurn | null): SelectionChip | null {
  const selection = turn?.material.selection;
  return selection
    ? { text: selection.text, pageNumbers: [...selection.pageNumbers] }
    : null;
}

function answerView(
  turn: AnswerTurn,
  materialOf: QuestionTurn | null,
  fullTexts: Record<string, FullTextEntry>,
): TurnView {
  const fullTextHash = materialOf?.material.fullTextHash;
  const entry = fullTextHash ? fullTexts[fullTextHash] : undefined;
  return {
    kind: "answer",
    id: turn.id,
    content: turn.content,
    status: turn.status,
    errorText: turn.errorText ?? null,
    reasoning: turn.reasoning
      ? { text: turn.reasoning, state: reasoningState(turn.status) }
      : null,
    selection: selectionChip(materialOf),
    carryFullText: materialOf?.material.carryFullText ?? false,
    fullText: entry ? { hash: entry.hash, text: entry.text } : null,
  };
}

function formatTokens(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`;
  }
  if (value >= 1000) {
    return `${Math.round(value / 1000)}K`;
  }
  return String(value);
}

function usageStatus(turns: Turn[]): UsageStatus {
  const empty: UsageStatus = {
    hasUsage: false,
    cachedPercent: null,
    contextPercent: null,
    tokensText: "",
  };
  const lastUsage = [...turns]
    .reverse()
    .find((turn) => turn.kind === "answer" && turn.usage) as
    Extract<Turn, { kind: "answer" }> | undefined;
  if (!lastUsage?.usage) {
    return empty;
  }
  const usage = lastUsage.usage;
  const status: UsageStatus = {
    hasUsage: true,
    cachedPercent:
      typeof usage.cached === "number" && usage.prompt > 0
        ? Math.round((usage.cached / usage.prompt) * 100)
        : null,
    contextPercent: null,
    tokensText: usage.contextWindow
      ? `${formatTokens(usage.prompt + usage.completion)}/${formatTokens(usage.contextWindow)}`
      : formatTokens(usage.prompt + usage.completion),
  };
  if (usage.contextWindow) {
    status.contextPercent =
      Math.round(
        ((usage.prompt + usage.completion) / usage.contextWindow) * 1000,
      ) / 10;
  }
  return status;
}

function modelChoice(
  profiles: ProfilesDocument,
  conversation: Conversation,
): ModelChoice | null {
  const resolved = resolveModel(
    profiles,
    conversation.currentProfileId,
    conversation.modelByProfile[conversation.currentProfileId],
  );
  if (!resolved) {
    return null;
  }
  return {
    profileId: resolved.profile.id,
    profileName: resolved.profile.name,
    modelId: resolved.model.id,
    modelName: resolved.model.displayName || resolved.model.modelName,
    showReasoning: resolved.model.showReasoning,
    multimodal: resolved.model.multimodal,
  };
}

function lastTurnStreaming(turns: Turn[]): boolean {
  const last = turns[turns.length - 1];
  return last?.kind === "answer" && last.status === "streaming";
}

/** danger 级通知要读，不自动消失；其余级别由侧边栏 4 秒后清掉。 */
export function noticeAutoDismisses(kind: NoticeKind): boolean {
  return kind !== "danger";
}

/** 视图状态的唯一入口：侧边栏骨架只按本函数的输出渲染。 */
export function deriveSidebarState(
  input: AttachmentConversationsState,
): SidebarState {
  const { conversation, profiles } = input;
  const multimodal =
    resolveModel(
      profiles,
      conversation.currentProfileId,
      conversation.modelByProfile[conversation.currentProfileId],
    )?.model.multimodal === true;
  const turns = conversation.turns.map((turn, index) => {
    const previous = conversation.turns[index - 1];
    return turn.kind === "question"
      ? questionView(turn, multimodal, input.images)
      : answerView(
          turn,
          previous?.kind === "question" ? previous : null,
          input.fullTexts,
        );
  });
  const current = modelChoice(profiles, conversation);
  const needsProfileSetup = current === null;
  const streaming = lastTurnStreaming(conversation.turns);
  return {
    conversation: {
      id: conversation.id,
      title: conversation.title,
      carryFullText: conversation.carryFullText,
    },
    turns,
    composer: {
      draft: input.draft,
      streaming,
      sendEnabled:
        !streaming && !needsProfileSetup && input.draft.text.trim().length > 0,
      unknownCommand: input.unknownCommand,
    },
    models: { current, configured: profiles.profiles.length > 0 },
    notice: input.notice,
    usage: usageStatus(conversation.turns),
    needsProfileSetup,
  };
}

/**
 * 侧边栏重新渲染的全部输入：就是 `deriveSidebarState` 的输出本身，
 * 输出变了才重渲染。
 */
export function renderKey(input: AttachmentConversationsState): string {
  return JSON.stringify(forRenderKey(deriveSidebarState(input)));
}

/**
 * 全文正文有几十到几百 KB，不进渲染键，只留指纹：指纹由正文算出，
 * 指纹变了键必变，而键的大小不随全文长度变。
 */
function forRenderKey(state: SidebarState): SidebarState {
  return {
    ...state,
    turns: state.turns.map((turn) =>
      turn.kind === "answer" && turn.fullText
        ? { ...turn, fullText: { ...turn.fullText, text: "" } }
        : turn,
    ),
  };
}
