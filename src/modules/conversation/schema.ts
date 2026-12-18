export type TitleSource = "temp" | "manual" | "ai";

/** `streaming` 只在内存表示这一轮还在收流式 delta，永不落盘。 */
export type AnswerStatus = "streaming" | "ok" | "stopped";

export interface SelectionMaterial {
  text: string;
  /** 页码，从 1 开始，跨页选中文字包含所有所在页。 */
  pageNumbers: number[];
}

export interface QuestionMaterial {
  selection?: SelectionMaterial;
  imageHashes: string[];
  carryFullText: boolean;
  fullTextHash?: string;
}

export interface Usage {
  prompt: number;
  completion: number;
  total: number;
  cached?: number;
  contextWindow?: number;
}

export interface QuestionTurn {
  kind: "question";
  id: string;
  text: string;
  createdAt: number;
  material: QuestionMaterial;
  profileId: string;
  modelId: string;
  /** 本轮实际发出的思考强度；模型未设置时没有这个键。 */
  reasoningEffort?: string;
}

export interface AnswerTurn {
  kind: "answer";
  id: string;
  content: string;
  reasoning?: string;
  usage?: Usage;
  status: AnswerStatus;
  /** 没说完的一轮里区分连接断开与用户停止；用户停止时没有。 */
  errorText?: string;
}

export type Turn = QuestionTurn | AnswerTurn;

export interface Conversation {
  id: string;
  title: string;
  titleSource: TitleSource;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number;
  carryFullText: boolean;
  currentProfileId: string;
  modelByProfile: Record<string, string>;
  turns: Turn[];
}

export interface FullTextEntry {
  hash: string;
  text: string;
  referenceCount: number;
}

export interface ImageEntry {
  hash: string;
  mimeType: string;
  width: number;
  height: number;
  byteLength: number;
  referenceCount: number;
}

export interface ConversationDocument {
  schemaVersion: number;
  libraryID: number;
  debugTitle?: string;
  debugPath?: string;
  activeConversationId: string;
  conversations: Conversation[];
  fullTexts?: Record<string, FullTextEntry>;
  images?: Record<string, ImageEntry>;
}

export const CONVERSATION_SCHEMA_VERSION = 3;

export function tempTitle(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > 30 ? trimmed.slice(0, 30) : trimmed;
}
