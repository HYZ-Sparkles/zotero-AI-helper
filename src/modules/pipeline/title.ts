import { createAbortController } from "../../utils/abort";
import type { Conversation } from "../conversation/schema";
import type { Model, Profile } from "../profiles/schema";
import {
  buildProbeBody,
  completeOnce,
  type NonStreamingOutcome,
} from "./nonStreaming";
import { chatCompletionsURL, type ChatMessage } from "./requestBuilder";
import type { Transport } from "./transport";

/** 标题只吃回答前 1000 字，不带材料与图片。 */
export const TITLE_ANSWER_LIMIT = 1000;

/** AI 标题硬上限，与提示词里的要求一致；超出按字截断。 */
export const TITLE_LIMIT = 10;

/** 单次标题请求的超时；超时与失败一样只保留临时标题。 */
export const TITLE_TIMEOUT_MS = 20_000;

export const TITLE_INSTRUCTION =
  "请为下面这段对话拟一个中文标题，不超过 10 个字，只输出标题本身，不要引号、句号或解释。";

export function titlePrompt(question: string, answer: string): string {
  const head =
    answer.length > TITLE_ANSWER_LIMIT
      ? answer.slice(0, TITLE_ANSWER_LIMIT)
      : answer;
  return `${TITLE_INSTRUCTION}\n\n提问：${question.trim()}\n回答：${head}`;
}

export function titleMessages(question: string, answer: string): ChatMessage[] {
  return [{ role: "user", content: titlePrompt(question, answer) }];
}

export function titleRequestBody(
  profile: Profile,
  model: Model,
  question: string,
  answer: string,
): Record<string, unknown> {
  return buildProbeBody(profile, model, titleMessages(question, answer));
}

export type TitleOutcome =
  { status: "ok"; content: string } | { status: "error"; errorText: string };

export interface TitleRequest {
  profile: Profile;
  model: Model;
  apiKey: string;
  question: string;
  answer: string;
  transport?: Transport;
  timeoutMs?: number;
}

function withTimeout(ms: number) {
  const controller = createAbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return {
    signal: controller.signal,
    clear() {
      clearTimeout(timer);
    },
  };
}

/** 独立的非流式标题请求；思考过程不参与结果，失败、超时与空正文都是 error。 */
export async function requestTitle(input: TitleRequest): Promise<TitleOutcome> {
  const timeout = withTimeout(input.timeoutMs ?? TITLE_TIMEOUT_MS);
  try {
    const outcome: NonStreamingOutcome = await completeOnce({
      url: chatCompletionsURL(input.profile),
      apiKey: input.apiKey,
      body: titleRequestBody(
        input.profile,
        input.model,
        input.question,
        input.answer,
      ),
      transport: input.transport,
      signal: timeout.signal,
    });
    return outcome.status === "ok"
      ? { status: "ok", content: outcome.content }
      : { status: "error", errorText: outcome.errorText };
  } finally {
    timeout.clear();
  }
}

/** 标题正文归一化：取首行、去引号与「标题：」前缀和尾部标点，按字截断到 10 字。 */
export function normalizeAiTitle(content: string): string {
  const line = content
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  if (!line) {
    return "";
  }
  const stripped = line
    .replace(/^标题[:：]\s*/, "")
    .replace(/^[\s"'“”‘’`。．.！!？?；;，,、]+/, "")
    .replace(/[\s"'“”‘’`。．.！!？?；;，,、]+$/, "");
  return Array.from(stripped).slice(0, TITLE_LIMIT).join("");
}

/**
 * 手动标题永远优先：用户已手动改名时丢弃晚到的 AI 结果；
 * 来源仍是 temp 或 ai 时接受，`/retry` 撤回后可以重新生成。
 */
export function acceptedAiTitle(
  conversation: Pick<Conversation, "titleSource">,
  content: string,
): string | null {
  if (conversation.titleSource === "manual") {
    return null;
  }
  return normalizeAiTitle(content) || null;
}
