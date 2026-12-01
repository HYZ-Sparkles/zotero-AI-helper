export interface ErrorDescription {
  /** 面向对话内出错行的可读摘要，不含技术细节。 */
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

export const CONTEXT_LIMIT_SUMMARY =
  "超过模型上下文上限，建议关闭携带全文或新建对话后重试";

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
];

const PARAMETER_WORDING = [
  /(unsupported|unrecognized|unknown|unexpected|invalid)\s+(parameter|argument|field|value)/i,
  /参数.*(不支持|无效|非法)/,
  /(不支持|无效|非法).*参数/,
];

/**
 * 参数被拒绝的 4xx：只在模型测试反馈里指出「编辑这个模型」，
 * 不删参、不自动重试。密钥、地址与上下文超限不属于这一类。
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
  return (
    GENERATION_PARAM_HINTS.some((hint) => hint.test(text)) ||
    PARAMETER_WORDING.some((hint) => hint.test(text))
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
