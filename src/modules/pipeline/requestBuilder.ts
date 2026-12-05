import type { AnswerTurn, QuestionTurn, Turn } from "../conversation/schema";
import type { Model, Profile } from "../profiles/schema";
import type { GenerationParams } from "../profiles/schema";
import { GENERATION_PARAM_KEYS } from "../profiles/schema";
import { pageTextBlock, type PageTexts } from "../materials/materials";

export interface TextContentPart {
  type: "text";
  text: string;
}

export interface ImageContentPart {
  type: "image_url";
  image_url: { url: string };
}

export type ContentPart = TextContentPart | ImageContentPart;

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string | ContentPart[];
}

export interface ImageRef {
  hash: string;
  /** OpenAI 风格 data URL。 */
  dataURL: string;
}

export interface ChatCoreParams {
  model: string;
  messages: ChatMessage[];
  stream: true;
  stream_options: { include_usage: true };
}

/** 只有出现且为有限数值的项才发送；未启用项不进请求体。 */
function definedGenerationParams(
  params: GenerationParams | undefined,
): GenerationParams {
  const defined: GenerationParams = {};
  for (const key of GENERATION_PARAM_KEYS) {
    const value = params?.[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      defined[key] = value;
    }
  }
  return defined;
}

/** 三个生成参数只由模型决定，公共参数里的同名键在装配层被忽略。 */
function commonParams(params: unknown): Record<string, unknown> {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return {};
  }
  const copy: Record<string, unknown> = {
    ...(params as Record<string, unknown>),
  };
  for (const key of GENERATION_PARAM_KEYS) {
    delete copy[key];
  }
  return copy;
}

/**
 * 浅合并顺序固定：接口公共参数 → 模型生成参数 → 模型思考参数 → 核心字段。
 * 生成参数只归属当前模型，因此排在公共参数之后；核心字段最后写入，
 * 先出现的同名键被覆盖；空参数对象等价于不发送。
 */
export function mergeParams(
  profile: Profile,
  model: Model,
  core: ChatCoreParams,
): Record<string, unknown> {
  const objectOrEmpty = (params: unknown): Record<string, unknown> =>
    params && typeof params === "object" && !Array.isArray(params)
      ? (params as Record<string, unknown>)
      : {};
  return {
    ...commonParams(profile.extraParams),
    ...definedGenerationParams(model.generationParams),
    ...objectOrEmpty(model.reasoningParams),
    ...core,
  };
}

/** 追加本轮提问的选中文字、页码与页文本；页文本只在本次请求携带。 */
export function attachSelection(
  content: string,
  selection: QuestionTurn["material"]["selection"],
  pageTexts: PageTexts = {},
): string {
  const text = selection?.text.trim();
  if (!text || !selection) {
    return content;
  }
  const pages = selection.pageNumbers.join("、");
  const label = pages ? `第 ${pages} 页选中文字：` : "选中文字：";
  const blocks = [`${label}\n${text}`];
  const pageBlock = pageTextBlock(selection.pageNumbers, pageTexts);
  if (pageBlock) {
    blocks.push(pageBlock);
  }
  blocks.push(content);
  return blocks.join("\n\n");
}

export function attachImages(
  message: ChatMessage,
  images: ImageRef[],
): ChatMessage {
  if (!images.length) {
    return message;
  }
  const parts: ContentPart[] =
    typeof message.content === "string"
      ? [{ type: "text", text: message.content }]
      : [...message.content];
  for (const image of images) {
    parts.push({ type: "image_url", image_url: { url: image.dataURL } });
  }
  return { ...message, content: parts };
}

/** 非多模态模型在请求组装层再剥一次图片，即使记录里仍保留引用。 */
export function stripImages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((message) => {
    if (typeof message.content === "string") {
      return message;
    }
    const parts = message.content.filter((part) => part.type !== "image_url");
    if (parts.length === 1 && parts[0].type === "text") {
      return { ...message, content: parts[0].text };
    }
    return { ...message, content: parts.length ? parts : "" };
  });
}

function imageRefsOf(hashes: string[], images: ImageRef[]): ImageRef[] {
  if (!hashes.length) {
    return [];
  }
  return images.filter((image) => hashes.includes(image.hash));
}

function assistantContent(turn: AnswerTurn): string {
  return turn.status === "error"
    ? (turn.errorText ?? turn.content)
    : turn.content;
}

export interface BuildMessagesInput {
  system: string;
  priorTurns: Turn[];
  question: QuestionTurn;
  multimodal: boolean;
  images?: ImageRef[];
  pageTexts?: PageTexts;
}

/**
 * 先前的轮次：提问与回答按原样回放，思考过程不回放。
 */
export function buildMessages(input: BuildMessagesInput): ChatMessage[] {
  const images = input.images ?? [];
  const messages: ChatMessage[] = [{ role: "system", content: input.system }];
  for (const turn of input.priorTurns) {
    messages.push(turnMessage(turn, images, input.pageTexts));
  }
  messages.push(turnMessage(input.question, images, input.pageTexts));
  return input.multimodal ? messages : stripImages(messages);
}

function turnMessage(
  turn: Turn,
  images: ImageRef[],
  pageTexts: PageTexts = {},
): ChatMessage {
  if (turn.kind === "answer") {
    return { role: "assistant", content: assistantContent(turn) };
  }
  return attachImages(
    {
      role: "user",
      content: attachSelection(
        turn.text,
        turn.material.selection,
        turn.material.carryFullText ? {} : pageTexts,
      ),
    },
    imageRefsOf(turn.material.imageHashes, images),
  );
}

export interface RequestBodyInput {
  profile: Profile;
  model: Model;
  system: string;
  priorTurns: Turn[];
  question: QuestionTurn;
  images?: ImageRef[];
  pageTexts?: PageTexts;
}

export function buildRequestBody(
  input: RequestBodyInput,
): Record<string, unknown> {
  const model = input.model;
  return mergeParams(input.profile, model, {
    model: model.modelName,
    messages: buildMessages({
      system: input.system,
      priorTurns: input.priorTurns,
      question: input.question,
      multimodal: model.multimodal,
      images: input.images,
      pageTexts: input.pageTexts,
    }),
    stream: true,
    stream_options: { include_usage: true },
  });
}

export function chatCompletionsURL(profile: Profile): string {
  const base = profile.baseURL.trim().replace(/\/+$/, "");
  return `${base}/chat/completions`;
}
