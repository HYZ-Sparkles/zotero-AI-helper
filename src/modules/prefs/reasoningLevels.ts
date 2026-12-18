import { builtInProviderForBaseURL } from "./builtInProviders";

/** 内置档位表：按供应商接口地址 + 模型名模式匹配，匹配不上返回空。 */
interface ReasoningLevelRule {
  baseURL: string;
  models: Array<{ pattern: RegExp; levels: string[] }>;
}

const GLM_THREE_LEVELS = ["max", "high", "low"];
const MINIMAX_FIVE_LEVELS = ["low", "medium", "high", "xhigh", "max"];

const BUILT_IN_REASONING_LEVELS: readonly ReasoningLevelRule[] = [
  {
    baseURL: "https://api.deepseek.com/v1",
    models: [
      {
        pattern: /^deepseek-flash$/i,
        levels: ["none", "low", "high", "max"],
      },
      {
        pattern: /^deepseek-v4-pro$/i,
        levels: ["none", "low", "high", "max"],
      },
    ],
  },
  {
    baseURL: "https://open.bigmodel.cn/api/paas/v4",
    models: [
      {
        pattern: /^glm-5\.2$/i,
        levels: ["none", "minimal", "low", "medium", "high", "xhigh", "max"],
      },
      { pattern: /^glm-5\.3$/i, levels: GLM_THREE_LEVELS },
      { pattern: /^glm-5\.3-flash$/i, levels: GLM_THREE_LEVELS },
      { pattern: /^glm-5\.3-flashx$/i, levels: GLM_THREE_LEVELS },
      { pattern: /^glm-5\.4$/i, levels: GLM_THREE_LEVELS },
    ],
  },
  {
    baseURL: "https://open.bigmodel.cn/api/coding/paas/v4",
    models: [
      { pattern: /^glm-5\.4$/i, levels: GLM_THREE_LEVELS },
      { pattern: /^glm-5\.3$/i, levels: GLM_THREE_LEVELS },
      { pattern: /^glm-5\.3-flash$/i, levels: GLM_THREE_LEVELS },
    ],
  },
  {
    baseURL: "https://api.minimaxi.com/v1",
    models: [
      { pattern: /^minimax-m4$/i, levels: MINIMAX_FIVE_LEVELS },
      { pattern: /^minimax-m4-highspeed$/i, levels: MINIMAX_FIVE_LEVELS },
      { pattern: /^minimax-m3\.1-flash$/i, levels: MINIMAX_FIVE_LEVELS },
      { pattern: /^minimax-m3$/i, levels: ["none"] },
      {
        pattern: /^deepseek-flash$/i,
        levels: ["low", "medium", "high", "xhigh", "max", "none"],
      },
    ],
  },
];

export function reasoningLevelsFor(
  baseURL: string,
  modelName: string,
): string[] {
  const canonical =
    builtInProviderForBaseURL(baseURL)?.baseURL ??
    baseURL.trim().replace(/\/+$/, "");
  const rule = BUILT_IN_REASONING_LEVELS.find(
    (item) => item.baseURL === canonical,
  );
  const model = rule?.models.find((item) => item.pattern.test(modelName));
  return model ? [...model.levels] : [];
}
