import type { Usage } from "../conversation/schema";
import {
  describeError,
  describeHttpStatus,
  isAbortError,
  logError,
  PipelineError,
  redact,
} from "./errors";
import { httpTransport } from "./httpTransport";
import { readSSEEvents } from "./sse";
import type { Transport } from "./transport";

export interface ChatDelta {
  content: string;
  reasoning: string;
}

export interface StreamChatOptions {
  url: string;
  apiKey: string;
  body: Record<string, unknown>;
  transport?: Transport;
  signal?: AbortSignal;
  onDelta?: (delta: ChatDelta) => void;
}

interface ChatOutcomeBase {
  content: string;
  reasoning: string;
  usage?: Usage;
}

export type ChatOutcome =
  | (ChatOutcomeBase & { status: "ok" | "stopped" })
  | (ChatOutcomeBase & { status: "error"; errorText: string });

type ReasoningField = "reasoning_content" | "reasoning";

interface StreamState {
  content: string;
  reasoning: string;
  reasoningField: ReasoningField | null;
  usage?: Usage;
  events: number;
}

function toNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function normalizeUsage(raw: unknown): Usage | undefined {
  if (!raw || typeof raw !== "object") {
    return undefined;
  }
  const record = raw as Record<string, any>;
  const prompt = toNumber(record.prompt_tokens);
  const completion = toNumber(record.completion_tokens);
  const total = toNumber(record.total_tokens);
  if (prompt === undefined && completion === undefined && total === undefined) {
    return undefined;
  }
  const usage: Usage = {
    prompt: prompt ?? 0,
    completion: completion ?? 0,
    total: total ?? (prompt ?? 0) + (completion ?? 0),
  };
  const cached = toNumber(record.prompt_tokens_details?.cached_tokens);
  if (cached !== undefined) {
    usage.cached = cached;
  }
  return usage;
}

/**
 * 思考过程字段按 reasoning_content → reasoning 顺序探测，本次请求锁定首个非空字段，
 * 之后只消费该字段；另一个字段即使同流出现也不追加。
 */
function appendReasoning(state: StreamState, delta: Record<string, any>): void {
  const candidates: ReasoningField[] = ["reasoning_content", "reasoning"];
  for (const field of candidates) {
    if (state.reasoningField && state.reasoningField !== field) {
      continue;
    }
    const value = delta[field];
    if (typeof value !== "string" || value === "") {
      continue;
    }
    state.reasoningField = field;
    state.reasoning += value;
    return;
  }
}

function applyEvent(state: StreamState, payload: string): void {
  let chunk: Record<string, any>;
  try {
    chunk = JSON.parse(payload);
  } catch {
    throw new PipelineError(
      "响应格式错误",
      `无法解析的 SSE data: ${payload.slice(0, 200)}`,
    );
  }
  state.events += 1;
  if (chunk?.usage) {
    const usage = normalizeUsage(chunk.usage);
    if (usage) {
      state.usage = usage;
    }
  }
  const choice = Array.isArray(chunk?.choices) ? chunk.choices[0] : undefined;
  const delta = choice?.delta;
  if (!delta || typeof delta !== "object") {
    return;
  }
  if (typeof delta.content === "string") {
    state.content += delta.content;
  }
  appendReasoning(state, delta);
}

async function readProviderMessage(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) {
      return "";
    }
    try {
      const parsed = JSON.parse(text) as Record<string, any>;
      const message =
        parsed?.error?.message ?? parsed?.message ?? parsed?.error ?? text;
      return typeof message === "string" ? message : JSON.stringify(message);
    } catch {
      return text;
    }
  } catch {
    return "";
  }
}

/**
 * 流式提问：正常返回 `ok`，客户端 AbortController 停止返回 `stopped`（保留半截回答），
 * 其余失败返回 `error` 且不自动重试。思考过程单独累积，永不并入正文。
 */
export async function streamChat(
  options: StreamChatOptions,
): Promise<ChatOutcome> {
  const transport = options.transport ?? httpTransport;
  const state: StreamState = {
    content: "",
    reasoning: "",
    reasoningField: null,
    events: 0,
  };
  const emit = () =>
    options.onDelta?.({ content: state.content, reasoning: state.reasoning });
  const outcome = (): ChatOutcomeBase => {
    const base: ChatOutcomeBase = {
      content: state.content,
      reasoning: state.reasoning,
    };
    if (state.usage) {
      base.usage = state.usage;
    }
    return base;
  };

  try {
    const response = await transport(options.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        Authorization: `Bearer ${options.apiKey}`,
      },
      body: JSON.stringify(options.body),
      signal: options.signal,
    });

    if (!response.ok) {
      const providerMessage = redact(await readProviderMessage(response), [
        options.apiKey,
      ]);
      const { summary, detail } = describeHttpStatus(
        response.status,
        providerMessage,
      );
      throw new PipelineError(summary, detail);
    }
    if (!response.body) {
      throw new PipelineError("响应为空", "响应没有可读的 body");
    }

    try {
      for await (const event of readSSEEvents(response.body)) {
        if (event.trim() === "[DONE]") {
          break;
        }
        applyEvent(state, event);
        emit();
      }
    } catch (error) {
      if (options.signal?.aborted || isAbortError(error)) {
        throw error;
      }
      if (error instanceof PipelineError) {
        throw error;
      }
      throw new PipelineError("响应未完成", describeError(error).detail);
    }

    if (options.signal?.aborted) {
      return { status: "stopped", ...outcome() };
    }
    if (!state.events) {
      throw new PipelineError("响应为空", "流里没有收到任何 SSE 事件");
    }
    return { status: "ok", ...outcome() };
  } catch (error) {
    if (options.signal?.aborted || isAbortError(error)) {
      return { status: "stopped", ...outcome() };
    }
    logError(error, [options.apiKey]);
    const { summary } = describeError(error);
    return { status: "error", errorText: summary, ...outcome() };
  }
}
