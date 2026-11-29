import type { AnswerTurn, QuestionTurn, Turn } from "../conversation/schema";
import type { Model, Profile } from "../profiles/schema";
import type { AdvancedParams } from "../profiles/schema";
import { pageTextBlock, type PageTexts } from "../context/materials";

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

function definedAdvanced(advanced: AdvancedParams): AdvancedParams {
  const params: AdvancedParams = {};
  if (typeof advanced.temperature === "number") {
    params.temperature = advanced.temperature;
  }
  if (typeof advanced.max_tokens === "number") {
    params.max_tokens = advanced.max_tokens;
  }
  if (typeof advanced.top_p === "number") {
    params.top_p = advanced.top_p;
  }
  return params;
}

/**
 * 浅合并顺序固定：配置高级字段 → 配置额外 JSON → 模型思考参数 → 核心字段。
 * 核心字段最后写入，先出现的同名键被覆盖；空参数对象等价于不发送。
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
    ...definedAdvanced(profile.advanced),
    ...objectOrEmpty(profile.extraParams),
    ...objectOrEmpty(model.reasoningParams),
    ...core,
  };
}

/** 追加本轮提问的选中文字、页码与涉及页全文；页文本只在本次请求携带。 */
export function attachSelection(
  content: string,
  selection: QuestionTurn["context"]["selection"],
  pageTexts: PageTexts = {},
): string {
  const text = selection?.text.trim();
  if (!text || !selection) {
    return content;
  }
  const pages = selection.pageLabels.join("、");
  const label = pages ? `第 ${pages} 页选中文字：` : "选中文字：";
  const blocks = [`${label}\n${text}`];
  const pageBlock = pageTextBlock(selection.pageLabels, pageTexts);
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
  history: Turn[];
  question: QuestionTurn;
  multimodal: boolean;
  images?: ImageRef[];
  pageTexts?: PageTexts;
}

/**
 * 线程即请求历史：提问与回答按原样回放，思考过程不回放。
 */
export function buildMessages(input: BuildMessagesInput): ChatMessage[] {
  const images = input.images ?? [];
  const messages: ChatMessage[] = [{ role: "system", content: input.system }];
  for (const turn of input.history) {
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
        turn.context.selection,
        turn.context.carryFullText ? {} : pageTexts,
      ),
    },
    imageRefsOf(turn.context.imageHashes, images),
  );
}

export interface RequestBodyInput {
  profile: Profile;
  model: Model;
  system: string;
  history: Turn[];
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
      history: input.history,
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
