/** OpenAI 兼容接口的内置服务商根地址；自定义地址由偏好面板内联输入。 */
export interface BuiltInProvider {
  name: string;
  baseURL: string;
  /** 同一供应商的其它接口地址：匹配层认，但不进内置服务商下拉。 */
  aliases?: string[];
  suggestedName: string;
  needsProxy?: boolean;
}

export const CUSTOM_PROVIDER = "__custom__";

export const BUILT_IN_PROVIDERS: readonly BuiltInProvider[] = [
  {
    name: "DeepSeek 官方 — api.deepseek.com",
    baseURL: "https://api.deepseek.com/v1",
    suggestedName: "DeepSeek 官方",
  },
  {
    name: "智谱 GLM — open.bigmodel.cn",
    baseURL: "https://open.bigmodel.cn/api/paas/v4",
    suggestedName: "智谱 GLM",
  },
  {
    name: "智谱 GLM Coding Plan — open.bigmodel.cn",
    baseURL: "https://open.bigmodel.cn/api/coding/paas/v4",
    suggestedName: "智谱 GLM Coding Plan",
  },
  {
    name: "MiniMax — api.minimaxi.com",
    baseURL: "https://api.minimaxi.com/v1",
    aliases: ["https://api.minimax.cn/v1"],
    suggestedName: "MiniMax",
  },
];

export function builtInProviderForBaseURL(
  baseURL: string,
): BuiltInProvider | undefined {
  const trimmed = baseURL.trim().replace(/\/+$/, "");
  return BUILT_IN_PROVIDERS.find(
    (provider) =>
      provider.baseURL === trimmed ||
      (provider.aliases ?? []).includes(trimmed),
  );
}

export function builtInProviderLabel(provider: BuiltInProvider): string {
  return provider.needsProxy ? `${provider.name} · 需代理` : provider.name;
}
