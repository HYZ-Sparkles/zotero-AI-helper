/** 内置档位表：按供应商接口地址 + 模型名模式匹配，匹配不上返回空。 */
interface ReasoningLevelRule {
  baseURLs: string[];
  models: Array<{ pattern: RegExp; levels: string[] }>;
}

const BUILT_IN_REASONING_LEVELS: readonly ReasoningLevelRule[] = [
  {
    baseURLs: ["https://api.deepseek.com/v1"],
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
];

export function reasoningLevelsFor(
  baseURL: string,
  modelName: string,
): string[] {
  const normalized = baseURL.trim().replace(/\/+$/, "");
  for (const rule of BUILT_IN_REASONING_LEVELS) {
    if (!rule.baseURLs.includes(normalized)) {
      continue;
    }
    for (const item of rule.models) {
      if (item.pattern.test(modelName)) {
        return [...item.levels];
      }
    }
  }
  return [];
}
