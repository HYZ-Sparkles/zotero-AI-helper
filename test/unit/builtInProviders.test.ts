import { describe, expect, it } from "vitest";
import {
  BUILT_IN_PROVIDERS,
  builtInProviderForBaseURL,
  normalizeBaseURL,
} from "../../src/modules/prefs/builtInProviders";

const DEEPSEEK_URL = "https://api.deepseek.com/v1";
const GLM_URL = "https://open.bigmodel.cn/api/paas/v4";
const GLM_CODING_URL = "https://open.bigmodel.cn/api/coding/paas/v4";
const MINIMAX_URL = "https://api.minimaxi.com/v1";
const MINIMAX_ALIAS_URL = "https://api.minimax.cn/v1";

describe("内置供应商清单", () => {
  it("只保留 DeepSeek、智谱 GLM、智谱 GLM Coding Plan 与 MiniMax", () => {
    expect(BUILT_IN_PROVIDERS.map((provider) => provider.baseURL)).toEqual([
      DEEPSEEK_URL,
      GLM_URL,
      GLM_CODING_URL,
      MINIMAX_URL,
    ]);
    expect(
      BUILT_IN_PROVIDERS.map((provider) => provider.suggestedName),
    ).toEqual(["DeepSeek 官方", "智谱 GLM", "智谱 GLM Coding Plan", "MiniMax"]);
    expect(BUILT_IN_PROVIDERS.map((provider) => provider.name)).toContain(
      "智谱 GLM Coding Plan — open.bigmodel.cn",
    );
  });

  it("别名地址不单列成下拉选项", () => {
    expect(
      BUILT_IN_PROVIDERS.some(
        (provider) => provider.baseURL === MINIMAX_ALIAS_URL,
      ),
    ).toBe(false);
  });
});

describe("接口地址归一", () => {
  it("去掉首尾空白与末尾斜杠", () => {
    expect(normalizeBaseURL(`  ${GLM_CODING_URL}/  `)).toBe(GLM_CODING_URL);
    expect(normalizeBaseURL(DEEPSEEK_URL)).toBe(DEEPSEEK_URL);
    expect(normalizeBaseURL("https://example.test/v1///")).toBe(
      "https://example.test/v1",
    );
  });
});

describe("内置供应商匹配", () => {
  it("按接口地址命中对应服务商，允许首尾空白与尾斜杠", () => {
    expect(builtInProviderForBaseURL(DEEPSEEK_URL)?.baseURL).toBe(DEEPSEEK_URL);
    expect(builtInProviderForBaseURL(GLM_URL)?.baseURL).toBe(GLM_URL);
    expect(builtInProviderForBaseURL(`  ${GLM_CODING_URL}/  `)?.baseURL).toBe(
      GLM_CODING_URL,
    );
    expect(builtInProviderForBaseURL(MINIMAX_URL)?.baseURL).toBe(MINIMAX_URL);
  });

  it("MiniMax 的国内地址当同一供应商的别名，命中同一个内置供应商", () => {
    expect(builtInProviderForBaseURL(MINIMAX_ALIAS_URL)?.baseURL).toBe(
      MINIMAX_URL,
    );
    expect(builtInProviderForBaseURL(`${MINIMAX_ALIAS_URL}/`)?.baseURL).toBe(
      MINIMAX_URL,
    );
  });

  it("被删服务商的地址不再命中内置供应商", () => {
    expect(
      builtInProviderForBaseURL("https://api.moonshot.cn/v1"),
    ).toBeUndefined();
    expect(
      builtInProviderForBaseURL(
        "https://dashscope.aliyuncs.com/compatible-mode/v1",
      ),
    ).toBeUndefined();
    expect(
      builtInProviderForBaseURL("https://api.siliconflow.cn/v1"),
    ).toBeUndefined();
    expect(
      builtInProviderForBaseURL("https://api.openai.com/v1"),
    ).toBeUndefined();
    expect(
      builtInProviderForBaseURL("https://openrouter.ai/api/v1"),
    ).toBeUndefined();
  });
});
