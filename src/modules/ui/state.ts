import type {
  AnswerStatus,
  Conversation,
  ImageEntry,
  QuestionTurn,
  Turn,
} from "../conversation/schema";
import type {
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

export type TurnView =
  | {
      kind: "question";
      id: string;
      text: string;
      selection: SelectionChip | null;
      images: ImageChip[];
      carryFullText: boolean;
    }
  | {
      kind: "answer";
      id: string;
      content: string;
      status: AnswerStatus;
      errorText: string | null;
      reasoning: ReasoningView | null;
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

export interface ViewInput {
  conversation: Conversation;
  profiles: ProfilesDocument;
  draft: Draft;
  streaming: boolean;
  notice: Notice | null;
  unknownCommand?: string | null;
  /** 流式期间尚未落回对话的正文与思考过程。 */
  streamingAnswer?: { content: string; reasoning: string };
  /** 流式期间已发出、尚未落回对话的提问；排在 streamingAnswer 之前。 */
  streamingQuestion?: QuestionTurn | null;
  /** 已落盘的图片条目，用于显示字节数。 */
  images?: Record<string, ImageEntry>;
}

function questionView(
  turn: QuestionTurn,
  multimodal: boolean,
  images: Record<string, ImageEntry> | undefined,
): TurnView {
  return {
    kind: "question",
    id: turn.id,
    text: turn.text,
    selection: turn.material.selection
      ? {
          text: turn.material.selection.text,
          pageNumbers: [...turn.material.selection.pageNumbers],
        }
      : null,
    images: turn.material.imageHashes.map((hash) => ({
      hash,
      byteLength: images?.[hash]?.byteLength ?? 0,
      sent: multimodal,
    })),
    carryFullText: turn.material.carryFullText,
  };
}

function turnView(
  turn: Turn,
  multimodal: boolean,
  images: Record<string, ImageEntry> | undefined,
): TurnView {
  if (turn.kind === "question") {
    return questionView(turn, multimodal, images);
  }
  return {
    kind: "answer",
    id: turn.id,
    content: turn.content,
    status: turn.status,
    errorText: turn.errorText ?? null,
    reasoning: turn.reasoning
      ? {
          text: turn.reasoning,
          state: turn.status === "stopped" ? "stopped" : "done",
        }
      : null,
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

/** 视图状态的唯一入口：侧边栏骨架只按本函数的输出渲染。 */
export function deriveSidebarState(input: ViewInput): SidebarState {
  const { conversation, profiles } = input;
  const multimodal =
    resolveModel(
      profiles,
      conversation.currentProfileId,
      conversation.modelByProfile[conversation.currentProfileId],
    )?.model.multimodal === true;
  const turns = conversation.turns.map((turn) =>
    turnView(turn, multimodal, input.images),
  );
  if (input.streaming && input.streamingAnswer) {
    if (input.streamingQuestion) {
      turns.push(turnView(input.streamingQuestion, multimodal, input.images));
    }
    turns.push({
      kind: "answer",
      id: "streaming-answer",
      content: input.streamingAnswer.content,
      status: "ok",
      errorText: null,
      reasoning: input.streamingAnswer.reasoning
        ? { text: input.streamingAnswer.reasoning, state: "streaming" }
        : null,
    });
  }
  const current = modelChoice(profiles, conversation);
  const needsProfileSetup = current === null;
  return {
    conversation: {
      id: conversation.id,
      title: conversation.title,
      carryFullText: conversation.carryFullText,
    },
    turns,
    composer: {
      draft: input.draft,
      streaming: input.streaming,
      sendEnabled:
        !input.streaming &&
        !needsProfileSetup &&
        input.draft.text.trim().length > 0,
      unknownCommand: input.unknownCommand ?? null,
    },
    models: { current, configured: profiles.profiles.length > 0 },
    notice: input.notice,
    usage: usageStatus(conversation.turns),
    needsProfileSetup,
  };
}
