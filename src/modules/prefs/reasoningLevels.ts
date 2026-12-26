import { builtInProviderForBaseURL } from "./builtInProviders";

interface ReasoningLevelRule {
  baseURL: string;
  models: Array<{ pattern: RegExp; levels: readonly string[] }>;
}

interface ModelNameRule {
  pattern: RegExp;
  levels: readonly string[];
}

/** 标准 7 档全集：档位不限的接口与手动启用思考强度时共用。 */
export const STANDARD_REASONING_LEVELS: readonly string[] = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

const DEEPSEEK_LEVELS = ["none", "low", "high", "max"];
const GLM_THREE_LEVELS = ["max", "high", "low"];
const MINIMAX_FIVE_LEVELS = ["low", "medium", "high", "xhigh", "max"];
const GPT6_ASTRA_LEVELS = ["low", "medium", "high", "xhigh"];
const GPT6_SOL_LEVELS = ["low", "medium", "high", "xhigh", "max"];
const GPT6_FULL_LEVELS = ["none", "low", "medium", "high", "xhigh", "max"];
const GEMINI_CARBON_LEVELS = ["low", "medium", "high"];
const GEMINI_FOUR_LEVELS = ["low", "medium", "high", "xhigh"];
const GEMINI_HELIUM_LEVELS = ["minimal", "low", "medium", "high", "xhigh"];

const BUILT_IN_REASONING_LEVELS: readonly ReasoningLevelRule[] = [
  {
    baseURL: "https://api.deepseek.com/v1",
    models: [
      { pattern: /^deepseek-flash$/i, levels: DEEPSEEK_LEVELS },
      { pattern: /^deepseek-v4-pro$/i, levels: DEEPSEEK_LEVELS },
    ],
  },
  {
    baseURL: "https://open.bigmodel.cn/api/paas/v4",
    models: [
      { pattern: /^glm-5\.2$/i, levels: STANDARD_REASONING_LEVELS },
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

/** 清单元数据没有档位时按归一化后的模型名匹配，与接口地址无关（docs/adr/0007）。 */
const MODEL_NAME_REASONING_LEVELS: readonly ModelNameRule[] = [
  { pattern: /^deepseek-flash$/i, levels: DEEPSEEK_LEVELS },
  { pattern: /^deepseek-v4-pro$/i, levels: DEEPSEEK_LEVELS },
  { pattern: /^glm-5\.2$/i, levels: STANDARD_REASONING_LEVELS },
  { pattern: /^glm-5\.3$/i, levels: GLM_THREE_LEVELS },
  { pattern: /^glm-5\.3-flash$/i, levels: GLM_THREE_LEVELS },
  { pattern: /^glm-5\.3-flashx$/i, levels: GLM_THREE_LEVELS },
  { pattern: /^glm-5\.4$/i, levels: GLM_THREE_LEVELS },
  { pattern: /^minimax-m4$/i, levels: MINIMAX_FIVE_LEVELS },
  { pattern: /^minimax-m4-highspeed$/i, levels: MINIMAX_FIVE_LEVELS },
  { pattern: /^minimax-m3\.1-flash$/i, levels: MINIMAX_FIVE_LEVELS },
  { pattern: /^minimax-m3$/i, levels: ["none"] },
  { pattern: /^gpt-6(?:\.\d+)?-astra$/i, levels: GPT6_ASTRA_LEVELS },
  { pattern: /^gpt-6(?:\.\d+)?-sol$/i, levels: GPT6_SOL_LEVELS },
  { pattern: /^gpt-6(?:\.\d+)?-terra$/i, levels: GPT6_FULL_LEVELS },
  { pattern: /^gpt-6(?:\.\d+)?-luna$/i, levels: GPT6_FULL_LEVELS },
  { pattern: /^gemini-4(?:\.\d+)?-carbon$/i, levels: GEMINI_CARBON_LEVELS },
  { pattern: /^gemini-4(?:\.\d+)?-neon$/i, levels: GEMINI_FOUR_LEVELS },
  { pattern: /^gemini-4(?:\.\d+)?-hydrogen$/i, levels: GEMINI_FOUR_LEVELS },
  { pattern: /^gemini-helium$/i, levels: GEMINI_HELIUM_LEVELS },
];

const MODEL_NAME_SUFFIXES: readonly RegExp[] = [
  /-(?:preview|latest)$/i,
  /-\d{8}$/,
  /-\d{4}-\d{2}-\d{2}$/,
  /-\d{4}$/,
];

export interface ReasoningFieldState {
  /** 是否展示「手动启用思考强度」开关：自动识别无档位或已手动启用。 */
  manual: boolean;
  /** 开关是否勾选。 */
  checked: boolean;
  /** 是否展示档位下拉：勾选了手动启用就不再有自动识别的下拉。 */
  showSelect: boolean;
  /** 下拉的档位集合：手动启用固定为标准 7 档。 */
  levels: string[];
}

/** 编辑页思考强度字段的呈现：自动识别无档位时改由手动开关接管。 */
export function reasoningFieldState(model: {
  manualReasoningEffort?: boolean;
  reasoningLevels: string[];
}): ReasoningFieldState {
  const checked = model.manualReasoningEffort === true;
  const manual = checked || model.reasoningLevels.length === 0;
  return {
    manual,
    checked,
    showSelect: !manual || checked,
    levels: manual
      ? [...STANDARD_REASONING_LEVELS]
      : [...model.reasoningLevels],
  };
}

export function reasoningLevelsFor(
  baseURL: string,
  modelName: string,
  metadataLevels?: string[],
): string[] {
  const builtIn = builtInReasoningLevelsFor(baseURL, modelName);
  if (!metadataLevels?.length) {
    return builtIn;
  }
  // 能否关闭思考强度以内置规则为准，且只对内置供应商官方地址补（docs/adr/0007）。
  if (
    builtInProviderForBaseURL(baseURL) &&
    builtIn.includes("none") &&
    !metadataLevels.includes("none")
  ) {
    return ["none", ...metadataLevels];
  }
  return [...metadataLevels];
}

function builtInReasoningLevelsFor(
  baseURL: string,
  modelName: string,
): string[] {
  const provider = builtInProviderForBaseURL(baseURL);
  if (provider) {
    const rule = BUILT_IN_REASONING_LEVELS.find(
      (item) => item.baseURL === provider.baseURL,
    );
    const model = rule?.models.find((item) => item.pattern.test(modelName));
    if (model) {
      return [...model.levels];
    }
  }
  const normalized = normalizeModelName(modelName);
  const matched = MODEL_NAME_REASONING_LEVELS.find((item) =>
    item.pattern.test(normalized),
  );
  return matched ? [...matched.levels] : [];
}

function normalizeModelName(modelName: string): string {
  const name = modelName.trim();
  const slash = name.lastIndexOf("/");
  let value = slash >= 0 ? name.slice(slash + 1) : name;
  for (;;) {
    const suffix = MODEL_NAME_SUFFIXES.find((pattern) => pattern.test(value));
    if (!suffix) {
      return value;
    }
    value = value.replace(suffix, "");
  }
}
