export type TitleSource = "temp" | "manual" | "ai";

export type AnswerStatus = "ok" | "stopped" | "error";

export interface SelectionContext {
  text: string;
  /** PDF 页标签，从 1 开始，跨页选择包含所有涉及页。 */
  pageLabels: number[];
}

export interface QuestionContext {
  selection?: SelectionContext;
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
  context: QuestionContext;
  profileId: string;
  modelId: string;
}

export interface AnswerTurn {
  kind: "answer";
  id: string;
  content: string;
  reasoning?: string;
  usage?: Usage;
  status: AnswerStatus;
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

export const CONVERSATION_SCHEMA_VERSION = 1;

export function tempTitle(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > 30 ? trimmed.slice(0, 30) : trimmed;
}
