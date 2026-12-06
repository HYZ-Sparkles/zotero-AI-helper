import type { PageTexts } from "../materials/materials";
import type {
  Conversation,
  QuestionTurn,
  SelectionMaterial,
} from "../conversation/schema";
import {
  buildMessages,
  type ChatMessage,
  type ImageRef,
} from "./requestBuilder";

/** 对话区里可见的一条提问回填到输入区的材料。 */
export interface RetryDraft {
  text: string;
  selection: SelectionMaterial | null;
  imageHashes: string[];
}

/** `/retry` 回填：对话区里显示什么，输入区就拿回什么。 */
export function retryDraft(turn: QuestionTurn): RetryDraft {
  const selection = turn.material.selection;
  return {
    text: turn.text,
    selection: selection
      ? { text: selection.text, pageNumbers: [...selection.pageNumbers] }
      : null,
    imageHashes: [...turn.material.imageHashes],
  };
}

export interface PriorTurnsInput {
  system: string;
  conversation: Conversation;
  question: QuestionTurn;
  multimodal: boolean;
  images?: ImageRef[];
  pageTexts?: PageTexts;
}

/**
 * 先前的轮次：可见提问、正常回答、停止后的半截回答与单行出错摘要按原样
 * 回放，思考过程不在其中。规则实现留在请求组装侧，两侧共用同一入口以免漂移。
 */
export function priorTurnMessages(input: PriorTurnsInput): ChatMessage[] {
  return buildMessages({
    system: input.system,
    priorTurns: input.conversation.turns,
    question: input.question,
    multimodal: input.multimodal,
    ...(input.images ? { images: input.images } : {}),
    ...(input.pageTexts ? { pageTexts: input.pageTexts } : {}),
  });
}
