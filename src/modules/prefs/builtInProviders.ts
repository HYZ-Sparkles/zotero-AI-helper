/** OpenAI 兼容接口的内置服务商根地址；自定义地址由偏好面板内联输入。 */
export interface BuiltInProvider {
  name: string;
  baseURL: string;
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
    name: "Kimi 官方 — api.moonshot.cn",
    baseURL: "https://api.moonshot.cn/v1",
    suggestedName: "Kimi 官方",
  },
  {
    name: "智谱 GLM — open.bigmodel.cn",
    baseURL: "https://open.bigmodel.cn/api/paas/v4",
    suggestedName: "智谱 GLM",
  },
  {
    name: "通义千问 — DashScope 兼容模式",
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    suggestedName: "通义千问 DashScope",
  },
  {
    name: "硅基流动 — api.siliconflow.cn",
    baseURL: "https://api.siliconflow.cn/v1",
    suggestedName: "硅基流动",
  },
  {
    name: "OpenAI 官方 — api.openai.com",
    baseURL: "https://api.openai.com/v1",
    suggestedName: "OpenAI 官方",
    needsProxy: true,
  },
  {
    name: "OpenRouter — openrouter.ai",
    baseURL: "https://openrouter.ai/api/v1",
    suggestedName: "OpenRouter",
    needsProxy: true,
  },
];

export function builtInProviderForBaseURL(
  baseURL: string,
): BuiltInProvider | undefined {
  const trimmed = baseURL.trim().replace(/\/+$/, "");
  return BUILT_IN_PROVIDERS.find((provider) => provider.baseURL === trimmed);
}

export function builtInProviderLabel(provider: BuiltInProvider): string {
  return provider.needsProxy ? `${provider.name} · 需代理` : provider.name;
}
