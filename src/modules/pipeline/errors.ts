export interface ErrorDescription {
  /** 面向对话区页脚与通知的可读摘要，不含技术细节。 */
  summary: string;
  /** 仅用于 Zotero 日志的详细信息。 */
  detail: string;
}

export class PipelineError extends Error {
  readonly summary: string;
  readonly detail: string;

  constructor(summary: string, detail?: string) {
    super(summary);
    this.name = "PipelineError";
    this.summary = summary;
    this.detail = detail ?? summary;
  }
}

const CONTEXT_LIMIT_HINTS = [
  /context[_ -]?length/i,
  /maximum context/i,
  /too many tokens/i,
  /exceeds? the (maximum )?context/i,
  /上下文(长度|上限)/,
];

const KEY_SHAPE = /\b(sk|oskv)[-_][A-Za-z0-9_\-.:]{6,}/g;
const CIPHER_SHAPE = /oskv1:[A-Za-z0-9+/=_-]+/g;

/** 先脱敏再落日志：已知密钥原文、形似密钥的串与完整密文都不出现在输出里。 */
export function redact(text: string, secrets: readonly string[] = []): string {
  let output = text;
  for (const secret of secrets) {
    const value = secret?.trim();
    if (!value) {
      continue;
    }
    output = output.split(value).join("***");
  }
  return output.replace(CIPHER_SHAPE, "***").replace(KEY_SHAPE, "***");
}

export const KEY_DECRYPT_SUMMARY =
  "无法解密已保存的密钥，请在偏好设置中重新输入";

/** 解密失败归一化：只保留错误类型，绝不回放接口返回的内容。 */
export function describeKeyDecryptFailure(error: unknown): ErrorDescription {
  const name = (error as { name?: string } | null)?.name ?? "Error";
  return {
    summary: KEY_DECRYPT_SUMMARY,
    detail: `${name}: key decrypt failed`,
  };
}

/** 配置或模型写盘失败时的统一摘要：技术细节只进 Zotero 日志。 */
export const SAVE_FAILED_SUMMARY = "保存失败，详情见 Zotero 日志";

export const CONTEXT_LIMIT_SUMMARY =
  "超过模型的上下文窗口，建议关闭携带全文或新建对话后重试";

export function describeHttpStatus(
  status: number,
  providerMessage = "",
): ErrorDescription {
  const hasContextHint = CONTEXT_LIMIT_HINTS.some((hint) =>
    hint.test(providerMessage),
  );
  if (hasContextHint) {
    return {
      summary: CONTEXT_LIMIT_SUMMARY,
      detail: `HTTP ${status}: ${providerMessage}`,
    };
  }
  if (status === 401 || status === 403) {
    return {
      summary: "密钥无效或无权限",
      detail: `HTTP ${status}: ${providerMessage}`,
    };
  }
  if (status === 404) {
    return {
      summary: "接口地址不可用",
      detail: `HTTP ${status}: ${providerMessage}`,
    };
  }
  if (status === 429) {
    return {
      summary: "请求过于频繁",
      detail: `HTTP ${status}: ${providerMessage}`,
    };
  }
  if (status >= 500) {
    return {
      summary: `服务端错误 ${status}`,
      detail: `HTTP ${status}: ${providerMessage}`,
    };
  }
  return {
    summary: `服务端返回 ${status}`,
    detail: `HTTP ${status}: ${providerMessage}`,
  };
}

const GENERATION_PARAM_HINTS = [
  /temperature/i,
  /top_p/i,
  /max_tokens/i,
  /max_completion_tokens/i,
  /reasoning[._\s-]?effort/i,
];

/** 明确的档位不支持提示：invalid / unsupported 与 effort 出现在同一句里。 */
const EFFORT_LEVEL_HINTS = [
  /(invalid|unsupported|unrecognized|unknown|not supported)[^.]{0,40}effort/i,
  /effort[^.]{0,40}(invalid|unsupported|not supported)/i,
];

/**
 * 4xx 且错误信息点到生成参数名（temperature / top_p / max_tokens / max_completion_tokens）
 * 或思考强度（参数名、明确的档位不支持提示）：在模型测试反馈里给出纠偏提示，
 * 不删参、不自动重试。
 * 只认参数名与明确提示，避免 `invalid parameter: messages` 这类请求体错误也被当成
 * 参数问题；`reasoning_content` 属于响应内容字段，不在其中。
 * 密钥、地址与上下文窗口超限同样不属于这一类。
 */
export function isParameterRejection(
  status: number,
  providerMessage = "",
): boolean {
  if (status !== 400 && status !== 422) {
    return false;
  }
  const text = providerMessage.trim();
  if (!text) {
    return false;
  }
  return [...GENERATION_PARAM_HINTS, ...EFFORT_LEVEL_HINTS].some((hint) =>
    hint.test(text),
  );
}

export function isAbortError(error: unknown): boolean {
  return (error as { name?: string } | null)?.name === "AbortError";
}

export function describeError(error: unknown): ErrorDescription {
  if (error instanceof PipelineError) {
    return { summary: error.summary, detail: error.detail };
  }
  if (isAbortError(error)) {
    return { summary: "请求已取消", detail: "aborted" };
  }
  if (error instanceof TypeError) {
    return { summary: "网络请求失败", detail: error.message };
  }
  if (error instanceof Error) {
    return { summary: "请求失败", detail: `${error.name}: ${error.message}` };
  }
  return { summary: "请求失败", detail: String(error) };
}

export function logKeyDecryptFailure(error: unknown): void {
  const described = describeKeyDecryptFailure(error);
  logError(new PipelineError(described.summary, described.detail));
}

export function logError(
  error: unknown,
  secrets: readonly string[] = [],
): void {
  const { summary, detail } = describeError(error);
  const message = redact(`[zotero-ai-helper] ${summary} | ${detail}`, secrets);
  const zotero = (globalThis as { Zotero?: { debug?: (msg: string) => void } })
    .Zotero;
  zotero?.debug?.(message);
}
