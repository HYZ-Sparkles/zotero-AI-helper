import type { Model, Profile } from "../profiles/schema";
import type { PageTexts } from "../context/materials";
import { registerImageReferences } from "../images/store";
import { streamChat } from "../pipeline/chat";
import type { ImageRef } from "../pipeline/requestBuilder";
import {
  buildRequestBody,
  chatCompletionsURL,
} from "../pipeline/requestBuilder";
import { buildSystem, type DocumentContext } from "../pipeline/systemPrompt";
import type { Transport } from "../pipeline/transport";
import type {
  AnswerTurn,
  Conversation,
  ConversationDocument,
  ImageEntry,
  QuestionContext,
  QuestionTurn,
} from "./schema";
import { tempTitle } from "./schema";

export interface AskProgress {
  content: string;
  reasoning: string;
}

export interface AskInput {
  conversation: Conversation;
  profile: Profile;
  model: Model;
  apiKey: string;
  question: string;
  context?: QuestionContext;
  /** 涉及页的全文，只在本次请求携带，不随提问存档。 */
  pageTexts?: PageTexts;
  attachment: DocumentContext;
  images?: ImageRef[];
  transport?: Transport;
  signal?: AbortSignal;
  onUpdate?: (progress: AskProgress) => void;
  now?: () => number;
  newId?: () => string;
}

export interface AskResult {
  conversation: Conversation;
  question: QuestionTurn;
  answer: AnswerTurn;
}

function defaultId(): string {
  const crypto = globalThis.crypto;
  if (crypto?.randomUUID) {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2);
}

function buildContext(
  conversation: Conversation,
  context?: QuestionContext,
): QuestionContext {
  const built: QuestionContext = {
    imageHashes: context?.imageHashes ?? [],
    carryFullText: context?.carryFullText ?? conversation.carryFullText,
  };
  if (context?.selection) {
    built.selection = context.selection;
  }
  if (context?.fullTextHash) {
    built.fullTextHash = context.fullTextHash;
  }
  return built;
}

export interface TerminalTurnInput {
  conversation: Conversation;
  question: QuestionTurn;
  answer: AnswerTurn;
  now?: () => number;
}

/**
 * 一轮提问的终态落回对话：首轮临时标题取提问前 30 字，
 * 已有标题（手动或 AI）不被覆盖。
 */
export function appendTerminalTurn(input: TerminalTurnInput): Conversation {
  const conversation = input.conversation;
  const isFirstQuestion = conversation.turns.length === 0;
  const title =
    isFirstQuestion && conversation.titleSource === "temp"
      ? tempTitle(input.question.text)
      : conversation.title;
  return {
    ...conversation,
    title,
    updatedAt: (input.now ?? Date.now)(),
    turns: [...conversation.turns, input.question, input.answer],
  };
}

export interface AddImageRefsInput {
  document: ConversationDocument;
  entries: ImageEntry[];
}

export interface AddImageRefsResult {
  document: ConversationDocument;
  /** 去重后的内容 hash，按首次出现顺序，写回提问的 imageHashes。 */
  hashes: string[];
}

/**
 * 提问携带的图片先按内容 hash 去重、再各记一次引用；同一张图在一次提问里
 * 重复出现不会重复计数。引用归零后的清理留给彻底删除对话时执行。
 */
export function addImageRefs(input: AddImageRefsInput): AddImageRefsResult {
  const unique = new Map<string, ImageEntry>();
  for (const entry of input.entries) {
    if (!unique.has(entry.hash)) {
      unique.set(entry.hash, entry);
    }
  }
  return {
    document: registerImageReferences(input.document, [...unique.values()]),
    hashes: [...unique.keys()],
  };
}

/**
 * 提问用例：装配 system 与历史 → 发送流式请求 → 以提问/回答两条 turn 落回对话。
 * 终态写盘由调用方负责，流式 delta 不写盘。
 */
export async function ask(input: AskInput): Promise<AskResult> {
  const now = input.now ?? (() => Date.now());
  const newId = input.newId ?? defaultId;
  const conversation = input.conversation;
  const context = buildContext(conversation, input.context);

  const question: QuestionTurn = {
    kind: "question",
    id: newId(),
    text: input.question,
    createdAt: now(),
    context,
    profileId: input.profile.id,
    modelId: input.model.id,
  };

  const system = buildSystem(input.attachment, {
    carryFullText: context.carryFullText,
  });
  const body = buildRequestBody({
    profile: input.profile,
    model: input.model,
    system,
    history: conversation.turns,
    question,
    images: input.images,
    pageTexts: input.pageTexts,
  });

  const outcome = await streamChat({
    url: chatCompletionsURL(input.profile),
    apiKey: input.apiKey,
    body,
    transport: input.transport,
    signal: input.signal,
    onDelta: input.onUpdate,
  });

  const answer: AnswerTurn = {
    kind: "answer",
    id: newId(),
    content: outcome.content,
    status: outcome.status,
  };
  if (outcome.reasoning) {
    answer.reasoning = outcome.reasoning;
  }
  if (outcome.usage) {
    const usage = { ...outcome.usage };
    if (typeof input.model.contextWindow === "number") {
      usage.contextWindow = input.model.contextWindow;
    }
    answer.usage = usage;
  }
  if (outcome.status === "error") {
    answer.errorText = outcome.errorText;
  }

  return {
    conversation: appendTerminalTurn({
      conversation,
      question,
      answer,
      now,
    }),
    question,
    answer,
  };
}
