import {
  builtInProviderForBaseURL,
  normalizeBaseURL,
} from "./builtInProviders";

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
  metadataLevels?: string[],
): string[] {
  const builtIn = builtInReasoningLevelsFor(baseURL, modelName);
  if (!metadataLevels?.length) {
    return builtIn;
  }
  // 能否关闭思考强度以内置表为准，其余档位以元数据为准（docs/adr/0005）。
  if (builtIn.includes("none") && !metadataLevels.includes("none")) {
    return ["none", ...metadataLevels];
  }
  return [...metadataLevels];
}

function builtInReasoningLevelsFor(
  baseURL: string,
  modelName: string,
): string[] {
  const canonical =
    builtInProviderForBaseURL(baseURL)?.baseURL ?? normalizeBaseURL(baseURL);
  const rule = BUILT_IN_REASONING_LEVELS.find(
    (item) => item.baseURL === canonical,
  );
  const model = rule?.models.find((item) => item.pattern.test(modelName));
  return model ? [...model.levels] : [];
}
