/**
 * OpenAI 兼容接口的预设根地址。端点已逐一核对；自定义地址由面板内联输入。
 */
export interface EndpointPreset {
  name: string;
  baseURL: string;
  suggestedName: string;
  needsProxy?: boolean;
}

export const CUSTOM_ENDPOINT = "__custom__";

export const ENDPOINT_PRESETS: readonly EndpointPreset[] = [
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
    name: "OpenAI 官方（需代理）— api.openai.com",
    baseURL: "https://api.openai.com/v1",
    suggestedName: "OpenAI 官方",
    needsProxy: true,
  },
  {
    name: "OpenRouter（需代理）— openrouter.ai",
    baseURL: "https://openrouter.ai/api/v1",
    suggestedName: "OpenRouter",
    needsProxy: true,
  },
];

export function presetForBaseURL(baseURL: string): EndpointPreset | undefined {
  const trimmed = baseURL.trim().replace(/\/+$/, "");
  return ENDPOINT_PRESETS.find((preset) => preset.baseURL === trimmed);
}

export function endpointLabel(preset: EndpointPreset): string {
  return preset.needsProxy ? `${preset.name} · 需代理` : preset.name;
}
