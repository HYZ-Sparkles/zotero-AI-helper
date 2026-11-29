import type { PageTexts } from "../context/materials";
import type {
  Conversation,
  QuestionTurn,
  SelectionContext,
} from "../conversation/schema";
import {
  buildMessages,
  type ChatMessage,
  type ImageRef,
} from "./requestBuilder";

/** 线程里可见的一条提问回填到输入区的材料。 */
export interface RetryDraft {
  text: string;
  selection: SelectionContext | null;
  imageHashes: string[];
}

/** `/retry` 回填：线程里显示什么，输入区就拿回什么。 */
export function retryDraft(turn: QuestionTurn): RetryDraft {
  const selection = turn.context.selection;
  return {
    text: turn.text,
    selection: selection
      ? { text: selection.text, pageLabels: [...selection.pageLabels] }
      : null,
    imageHashes: [...turn.context.imageHashes],
  };
}

export interface VisibleHistoryInput {
  system: string;
  conversation: Conversation;
  question: QuestionTurn;
  multimodal: boolean;
  images?: ImageRef[];
  pageTexts?: PageTexts;
}

/**
 * 线程即请求历史：可见提问、正常回答、停止后的半截回答与单行出错摘要按原样
 * 回放，思考过程不在其中。规则实现留在请求组装侧，两侧共用同一入口以免漂移。
 */
export function replayVisibleThread(input: VisibleHistoryInput): ChatMessage[] {
  return buildMessages({
    system: input.system,
    history: input.conversation.turns,
    question: input.question,
    multimodal: input.multimodal,
    ...(input.images ? { images: input.images } : {}),
    ...(input.pageTexts ? { pageTexts: input.pageTexts } : {}),
  });
}
