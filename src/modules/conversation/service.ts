import {
  cacheFullText,
  type FullTextMaterial,
} from "../materials/fullTextCache";
import type { PageTexts } from "../materials/materials";
import { registerImageReferences } from "../images/store";
import type { Model, Profile, ProfilesDocument } from "../profiles/schema";
import { findProfile } from "../profiles/schema";
import { resolveModel } from "../profiles/resolve";
import { streamChat } from "../pipeline/chat";
import { retryDraft, type RetryDraft } from "../pipeline/priorTurns";
import type { ImageRef } from "../pipeline/requestBuilder";
import {
  buildRequestBody,
  chatCompletionsURL,
} from "../pipeline/requestBuilder";
import { buildSystem, type DocumentContext } from "../pipeline/systemPrompt";
import { acceptedAiTitle, requestTitle } from "../pipeline/title";
import type { Transport } from "../pipeline/transport";
import type {
  AnswerTurn,
  Conversation,
  ConversationDocument,
  ImageEntry,
  QuestionMaterial,
  QuestionTurn,
} from "./schema";
import { createConversationRecord } from "./store";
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
  material?: QuestionMaterial;
  /** 所在页的页文本，只在本次请求携带，不随提问存档。 */
  pageTexts?: PageTexts;
  attachment: DocumentContext;
  images?: ImageRef[];
  transport?: Transport;
  signal?: AbortSignal;
  onUpdate?: (progress: AskProgress) => void;
  /** 提问构造完成后、请求发出前回调一次，供侧边栏先把提问渲染进对话区。 */
  onQuestion?: (question: QuestionTurn) => void;
  now?: () => number;
  newId?: () => string;
}

export interface AskResult {
  conversation: Conversation;
  question: QuestionTurn;
  answer: AnswerTurn;
  /** 首轮正常完成时发起的一次性标题请求，成功为 AI 标题正文；其余情况为 null。 */
  titleTask: Promise<string | null> | null;
}

function defaultId(): string {
  const crypto = globalThis.crypto;
  if (crypto?.randomUUID) {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2);
}

function buildMaterial(
  conversation: Conversation,
  material?: QuestionMaterial,
): QuestionMaterial {
  const built: QuestionMaterial = {
    imageHashes: material?.imageHashes ?? [],
    carryFullText: material?.carryFullText ?? conversation.carryFullText,
  };
  if (material?.selection) {
    built.selection = material.selection;
  }
  if (material?.fullTextHash) {
    built.fullTextHash = material.fullTextHash;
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

export interface RetractLastTurnInput {
  conversation: Conversation;
  now?: () => number;
}

export interface RetractLastTurnResult {
  /** 没有成对的提问与回答时为 false，对话原样返回。 */
  retracted: boolean;
  conversation: Conversation;
  draft: RetryDraft | null;
}

/**
 * `/retry`：原子撤回最后一轮的提问与回答，把对话区里可见的材料交回输入区，
 * 只回填不重发。首轮被撤回且标题不是手动来源时恢复临时标题，
 * 新的首轮正常完成后可以再次生成。
 */
export function retractLastTurn(
  input: RetractLastTurnInput,
): RetractLastTurnResult {
  const conversation = input.conversation;
  const answer = conversation.turns[conversation.turns.length - 1];
  const question = conversation.turns[conversation.turns.length - 2];
  if (question?.kind !== "question" || answer?.kind !== "answer") {
    return { retracted: false, conversation, draft: null };
  }
  const turns = conversation.turns.slice(0, -2);
  const backToTemp =
    turns.length === 0 && conversation.titleSource !== "manual";
  return {
    retracted: true,
    conversation: {
      ...conversation,
      title: backToTemp ? tempTitle(question.text) : conversation.title,
      titleSource: backToTemp ? "temp" : conversation.titleSource,
      updatedAt: (input.now ?? Date.now)(),
      turns,
    },
    draft: retryDraft(question),
  };
}

export interface NewConversationInput {
  document: ConversationDocument;
  /** 当前显示的对话，可能尚未落盘。 */
  conversation: Conversation;
  /** 新对话的起点：全局上次使用配置及其默认模型。 */
  profileId: string;
  modelId: string;
  now?: () => number;
}

export interface NewConversationResult {
  created: boolean;
  conversation: Conversation;
  /** 旧对话原样保留；新对话在首条提问前不单独写盘，空对话不落盘由写盘侧过滤。 */
  document: ConversationDocument;
}

/** 新建对话：当前对话为空时无操作。 */
export function newConversation(
  input: NewConversationInput,
): NewConversationResult {
  if (input.conversation.turns.length === 0) {
    return {
      created: false,
      conversation: input.conversation,
      document: input.document,
    };
  }
  const conversation = createConversationRecord({
    profileId: input.profileId,
    modelId: input.modelId,
    now: input.now,
  });
  return {
    created: true,
    conversation,
    document: {
      ...input.document,
      activeConversationId: conversation.id,
      conversations: [...input.document.conversations, conversation],
    },
  };
}

export interface RenameInput {
  document: ConversationDocument;
  conversationId: string;
  title: string;
  now?: () => number;
}

/** 手动改名：空白标题不生效，来源标记为 manual，晚到的 AI 标题不再覆盖。 */
export function rename(input: RenameInput): ConversationDocument {
  const title = input.title.trim();
  if (!title) {
    return input.document;
  }
  const now = (input.now ?? Date.now)();
  return {
    ...input.document,
    conversations: input.document.conversations.map((conversation) =>
      conversation.id === input.conversationId
        ? { ...conversation, title, titleSource: "manual", updatedAt: now }
        : conversation,
    ),
  };
}

export interface ApplyAiTitleInput {
  document: ConversationDocument;
  conversationId: string;
  /** 标题请求返回的正文；空正文按未接受处理。 */
  content: string;
  now?: () => number;
}

export interface ApplyAiTitleResult {
  document: ConversationDocument;
  conversation: Conversation;
}

/**
 * AI 标题到达：手动标题优先，晚到的结果直接丢弃；否则写入标题并把来源标记为 ai。
 * 返回 null 表示未接受，调用方不写盘。
 */
export function applyAiTitle(
  input: ApplyAiTitleInput,
): ApplyAiTitleResult | null {
  const target = input.document.conversations.find(
    (conversation) => conversation.id === input.conversationId,
  );
  if (!target) {
    return null;
  }
  const title = acceptedAiTitle(target, input.content);
  if (!title) {
    return null;
  }
  const conversation: Conversation = {
    ...target,
    title,
    titleSource: "ai",
    updatedAt: (input.now ?? Date.now)(),
  };
  return {
    conversation,
    document: {
      ...input.document,
      conversations: input.document.conversations.map((item) =>
        item.id === conversation.id ? conversation : item,
      ),
    },
  };
}

export interface SwitchActiveInput {
  document: ConversationDocument;
  profiles: ProfilesDocument;
  conversationId: string;
  /** 全局上次使用配置；对话记住的配置被删除时用它回退。 */
  lastProfileId?: string;
}

/**
 * 切回对话用过的配置时恢复当时模型，未用过则用该配置的默认模型；
 * 配置或模型失效时静默回退，记住的失效配置映射同时丢弃。
 */
export function switchActive(input: SwitchActiveInput): ConversationDocument {
  const target = input.document.conversations.find(
    (conversation) => conversation.id === input.conversationId,
  );
  if (!target) {
    return input.document;
  }
  const conversation = restoreModelMemory(
    target,
    input.profiles,
    input.lastProfileId ?? "",
  );
  return {
    ...input.document,
    activeConversationId: conversation.id,
    conversations: input.document.conversations.map((item) =>
      item.id === conversation.id ? conversation : item,
    ),
  };
}

function restoreModelMemory(
  conversation: Conversation,
  profiles: ProfilesDocument,
  lastProfileId: string,
): Conversation {
  const modelByProfile: Record<string, string> = {};
  for (const [profileId, modelId] of Object.entries(
    conversation.modelByProfile,
  )) {
    if (findProfile(profiles, profileId)) {
      modelByProfile[profileId] = modelId;
    }
  }
  const resolved = resolveModel(
    profiles,
    conversation.currentProfileId,
    modelByProfile[conversation.currentProfileId],
    lastProfileId,
  );
  if (!resolved) {
    return { ...conversation, currentProfileId: "", modelByProfile };
  }
  return {
    ...conversation,
    currentProfileId: resolved.profile.id,
    modelByProfile: {
      ...modelByProfile,
      [resolved.profile.id]: resolved.model.id,
    },
  };
}

export interface TrashConversationInput {
  document: ConversationDocument;
  conversationId: string;
  /** 当前对话被删且没有其他未删对话时，用它新建空对话。 */
  profileId: string;
  modelId: string;
  now?: () => number;
}

/**
 * 移入回收站：只写删除时间并隐藏，不能继续提问。当前对话被删后切到最近更新的
 * 未删对话，没有则新建空对话。
 */
export function trashConversation(
  input: TrashConversationInput,
): ConversationDocument {
  const target = input.document.conversations.find(
    (conversation) => conversation.id === input.conversationId,
  );
  if (!target || target.deletedAt) {
    return input.document;
  }
  const now = (input.now ?? Date.now)();
  let conversations = input.document.conversations.map((conversation) =>
    conversation.id === target.id
      ? { ...conversation, deletedAt: now }
      : conversation,
  );
  let activeConversationId = input.document.activeConversationId;
  if (activeConversationId === target.id) {
    const mostRecent = conversations
      .filter((conversation) => !conversation.deletedAt)
      .sort((left, right) => right.updatedAt - left.updatedAt)[0];
    if (mostRecent) {
      activeConversationId = mostRecent.id;
    } else {
      const created = createConversationRecord({
        profileId: input.profileId,
        modelId: input.modelId,
        now: input.now,
      });
      conversations = [...conversations, created];
      activeConversationId = created.id;
    }
  }
  return { ...input.document, activeConversationId, conversations };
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

export interface SetCarryFullTextInput {
  document: ConversationDocument;
  conversation: Conversation;
  carryFullText: boolean;
  /** 首次打开时提取到的全文；关闭时不需要。 */
  fullText?: FullTextMaterial;
  now?: () => number;
}

export interface SetCarryFullTextResult {
  document: ConversationDocument;
  conversation: Conversation;
}

/**
 * 携带全文按对话保存：开关打开时把全文按内容 hash 缓存进文档，后续提问与
 * 重启后直接复用。写盘由调用方在开关切换时执行，流式 delta 不写盘。
 */
export function setCarryFullText(
  input: SetCarryFullTextInput,
): SetCarryFullTextResult {
  const conversation: Conversation = {
    ...input.conversation,
    carryFullText: input.carryFullText,
    updatedAt: (input.now ?? Date.now)(),
  };
  const document = input.fullText
    ? cacheFullText(input.document, input.fullText)
    : input.document;
  return {
    document: {
      ...document,
      conversations: document.conversations.map((item) =>
        item.id === conversation.id ? conversation : item,
      ),
    },
    conversation,
  };
}

/**
 * 提问用例：装配 system 与历史 → 发送流式请求 → 以一轮（提问 + 回答）落回对话。
 * 终态写盘由调用方负责，流式 delta 不写盘。
 */
export async function ask(input: AskInput): Promise<AskResult> {
  const now = input.now ?? (() => Date.now());
  const newId = input.newId ?? defaultId;
  const conversation = input.conversation;
  const material = buildMaterial(conversation, input.material);

  const question: QuestionTurn = {
    kind: "question",
    id: newId(),
    text: input.question,
    createdAt: now(),
    material,
    profileId: input.profile.id,
    modelId: input.model.id,
  };

  const isFirstTurn = conversation.turns.length === 0;

  input.onQuestion?.(question);

  const system = buildSystem(input.attachment, {
    carryFullText: material.carryFullText,
  });
  const body = buildRequestBody({
    profile: input.profile,
    model: input.model,
    system,
    priorTurns: conversation.turns,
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

  const titleTask =
    isFirstTurn && answer.status === "ok"
      ? requestTitle({
          profile: input.profile,
          model: input.model,
          apiKey: input.apiKey,
          question: question.text,
          answer: answer.content,
          transport: input.transport,
        }).then((outcome) => (outcome.status === "ok" ? outcome.content : null))
      : null;

  return {
    conversation: appendTerminalTurn({
      conversation: {
        ...conversation,
        currentProfileId: question.profileId,
        modelByProfile: {
          ...conversation.modelByProfile,
          [question.profileId]: question.modelId,
        },
      },
      question,
      answer,
      now,
    }),
    question,
    answer,
    titleTask,
  };
}
