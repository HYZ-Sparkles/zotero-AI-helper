import type {
  AskInput,
  AskResult,
} from "../../src/modules/conversation/service";
import { ask, beginTurn } from "../../src/modules/conversation/service";
import type {
  Conversation,
  QuestionMaterial,
} from "../../src/modules/conversation/schema";
import type { Model, Profile } from "../../src/modules/profiles/schema";
import type { Transport } from "../../src/modules/pipeline/transport";
import { ReadableStream } from "node:stream/web";

export interface RecordedRequest {
  url: string;
  init: RequestInit;
  body: any;
}

type Responder = (
  url: string,
  init: RequestInit,
  attempt: number,
) => Response | Promise<Response>;

/**
 * 截获请求并交给 responder 应答。断言只读 `requests[i].body`（请求体 JSON）
 * 与 `url`，不触碰内部状态。
 */
export function recordTransport(responder: Responder) {
  const requests: RecordedRequest[] = [];
  const transport: Transport = async (url, init) => {
    requests.push({
      url,
      init,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return responder(url, init, requests.length);
  };
  return { transport, requests };
}

/** 按给定 chunk 顺序推流的 SSE 响应，chunk 可以是 string 或 Uint8Array（用于断块）。 */
export function scriptedSSE(chunks: Array<string | Uint8Array>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(
          typeof chunk === "string" ? encoder.encode(chunk) : chunk,
        );
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

/** 按固定字节宽度切块，用于制造 UTF-8 字符与事件边界被切断的情况。 */
export function slicedBytes(text: string, width: number): Uint8Array[] {
  const bytes = new TextEncoder().encode(text);
  const slices: Uint8Array[] = [];
  for (let start = 0; start < bytes.length; start += width) {
    slices.push(bytes.slice(start, start + width));
  }
  return slices;
}

/** 先推入已有 chunk，随后只在 signal 中止时以 AbortError 结束的流。 */
export function abortableSSE(
  chunks: Array<string | Uint8Array>,
  signal: AbortSignal,
): Response {
  const encoder = new TextEncoder();
  const abort = () => new DOMException("aborted", "AbortError");
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(
          typeof chunk === "string" ? encoder.encode(chunk) : chunk,
        );
      }
      if (signal.aborted) {
        controller.error(abort());
        return;
      }
      signal.addEventListener(
        "abort",
        () => {
          try {
            controller.error(abort());
          } catch {
            return;
          }
        },
        { once: true },
      );
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

export function errorResponse(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export function sseData(payload: unknown): string {
  const data = typeof payload === "string" ? payload : JSON.stringify(payload);
  return `data: ${data}\n\n`;
}

export const DONE = "data: [DONE]\n\n";

export function answerChunk(content: string, extra: object = {}): object {
  return {
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
    ...extra,
  };
}

export function reasoningChunk(delta: object, extra: object = {}): object {
  return { choices: [{ index: 0, delta, finish_reason: null }], ...extra };
}

export function usageOnlyChunk(usage: object): object {
  return { choices: [], usage };
}

export const defaultProfile: Profile = {
  id: "profile-1",
  name: "本地测试配置",
  baseURL: "https://example.test/v1",
  keyCipher: "oskv1:placeholder",
  extraParams: {},
};

export const defaultModel: Model = {
  id: "model-1",
  modelName: "test-model",
  displayName: "测试模型",
  contextWindow: 128000,
  multimodal: false,
  showReasoning: true,
  reasoningParams: {},
  isDefault: true,
};

export const defaultAttachment = {
  title: "注意力机制综述",
  abstract: "本文综述了注意力机制在自然语言处理中的研究进展。",
  fullText:
    "第 1 页\n注意力机制最早由机器翻译任务引入。\n第 2 页\n随后扩展到视觉任务。",
};

export function emptyConversation(
  overrides: Partial<Conversation> = {},
): Conversation {
  return {
    id: "conversation-1",
    title: "新对话",
    titleSource: "temp",
    createdAt: 1,
    updatedAt: 1,
    carryFullText: false,
    currentProfileId: defaultProfile.id,
    modelByProfile: { [defaultProfile.id]: defaultModel.id },
    turns: [],
    ...overrides,
  };
}

let idCounter = 0;

export interface AskOverrides extends Partial<Omit<AskInput, "conversation">> {
  conversation?: Conversation;
  question?: string;
  material?: QuestionMaterial;
}

/** 一轮自发送时成立：先 `beginTurn` 把提问与流式回答放进对话，再发请求。 */
export function runAsk(overrides: AskOverrides = {}): Promise<AskResult> {
  const { question, material, ...input } = overrides;
  const profile = input.profile ?? defaultProfile;
  const model = input.model ?? defaultModel;
  const begun = beginTurn({
    conversation: input.conversation ?? emptyConversation(),
    text: question ?? "什么是注意力机制？",
    ...(material ? { material } : {}),
    profile,
    model,
    now: () => 1_700_000_000_000 + idCounter,
    newId: () => `id-${++idCounter}`,
  });
  return ask({
    ...input,
    conversation: begun.conversation,
    profile,
    model,
    apiKey: input.apiKey ?? "sk-seam1-test-key",
    attachment: input.attachment ?? defaultAttachment,
  });
}

export interface UntilOptions {
  attempts?: number;
  intervalMs?: number;
}

/** 轮询到条件成立；默认 200 次 × 20ms，够等一次写盘或一次后台标题请求。 */
export async function until(
  predicate: () => boolean | Promise<boolean>,
  message: string,
  options: UntilOptions = {},
): Promise<void> {
  const attempts = options.attempts ?? 200;
  const intervalMs = options.intervalMs ?? 20;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(message);
}
