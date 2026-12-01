import type { Model, Profile } from "../profiles/schema";
import {
  describeError,
  describeHttpStatus,
  isParameterRejection,
  logError,
  PipelineError,
  redact,
} from "./errors";
import { httpTransport } from "./httpTransport";
import type { ChatCoreParams, ChatMessage } from "./requestBuilder";
import { mergeParams } from "./requestBuilder";
import type { Transport } from "./transport";

export type NonStreamingOutcome =
  | { status: "ok"; content: string }
  | {
      status: "error";
      errorText: string;
      httpStatus?: number;
      /** 4xx 且接口明确拒绝生成参数：由调用方给出「编辑这个模型」路径。 */
      parameterRejected?: boolean;
    };

export interface NonStreamingRequest {
  url: string;
  apiKey: string;
  body: Record<string, unknown>;
  transport?: Transport;
  signal?: AbortSignal;
}

/** 要求只回复 OK 的最短探针提示，用于连接测试。 */
export const CONNECTION_TEST_PROMPT = "请只回复 OK，不要添加其他内容。";

/**
 * 非流式核心字段只有 model / messages / stream:false，
 * 没有 stream_options；其余参数由 mergeParams 按同一顺序合并。
 */
export function buildNonStreamingBody(
  profile: Profile,
  model: Model,
  messages: ChatMessage[],
): Record<string, unknown> {
  const core = { model: model.modelName, messages, stream: false };
  return mergeParams(profile, model, core as unknown as ChatCoreParams);
}

/**
 * 标题生成与连接测试按 spec §4 不发送 max_tokens，其余高级参数与额外 JSON 沿用。
 */
export function buildProbeBody(
  profile: Profile,
  model: Model,
  messages: ChatMessage[],
): Record<string, unknown> {
  const body = buildNonStreamingBody(profile, model, messages);
  delete body.max_tokens;
  return body;
}

export function connectionTestBody(
  profile: Profile,
  model: Model,
): Record<string, unknown> {
  return buildProbeBody(profile, model, [
    { role: "user", content: CONNECTION_TEST_PROMPT },
  ]);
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

/** 只取正文；`reasoning_content` 与 `reasoning` 一律丢弃，不并入回答。 */
function messageContent(payload: unknown): string {
  const message = (payload as Record<string, any>)?.choices?.[0]?.message;
  if (!message || typeof message !== "object") {
    throw new PipelineError("响应格式错误", "响应里没有 message");
  }
  return typeof message.content === "string" ? message.content : "";
}

/**
 * 非流式补全：标题生成与连接测试共用。返回 `ok` 时只有正文、不带用量，
 * 因此不会污染对话历史与对话用量；失败归一化成可读摘要 + HTTP 状态。
 */
export async function completeOnce(
  input: NonStreamingRequest,
): Promise<NonStreamingOutcome> {
  const transport = input.transport ?? httpTransport;
  try {
    const response = await transport(input.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${input.apiKey}`,
      },
      body: JSON.stringify(input.body),
      signal: input.signal,
    });

    if (!response.ok) {
      const providerMessage = redact(await readProviderMessage(response), [
        input.apiKey,
      ]);
      const described = describeHttpStatus(response.status, providerMessage);
      logError(new PipelineError(described.summary, described.detail), [
        input.apiKey,
      ]);
      const rejected = isParameterRejection(response.status, providerMessage);
      return {
        status: "error",
        errorText: described.summary,
        httpStatus: response.status,
        ...(rejected ? { parameterRejected: true } : {}),
      };
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new PipelineError("响应格式错误", "响应不是 JSON");
    }
    const content = messageContent(payload);
    if (!content.trim()) {
      return { status: "error", errorText: "响应为空" };
    }
    return { status: "ok", content };
  } catch (error) {
    logError(error, [input.apiKey]);
    return { status: "error", errorText: describeError(error).summary };
  }
}
