// @ts-check Let TS check this config file

import zotero from "@zotero-plugin/eslint-config";

/**
 * 插件代码跑在 Zotero 的 `Cu.Sandbox` 里，Web 全局只有 `wantGlobalProperties`
 * 白名单里的那些（`fetch`、`Blob`、`crypto`、`TextDecoder`、`URL`、`XMLHttpRequest`…），
 * 这里列出白名单之外、容易被顺手用上的全局。见 docs/agents/zotero-host-constraints.md「插件沙箱缺失的 Web 全局」。
 */
const SANDBOX_MISSING_GLOBALS = [
  "AbortController",
  "ResizeObserver",
  "AbortSignal",
  "console",
  "document",
  "window",
  "navigator",
  "location",
  "localStorage",
  "sessionStorage",
  "indexedDB",
  "performance",
  "queueMicrotask",
  "structuredClone",
  "ReadableStream",
  "WritableStream",
  "TransformStream",
  "Headers",
  "Request",
  "Response",
  "FormData",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "getComputedStyle",
  "matchMedia",
];

export default zotero({
  overrides: [
    {
      files: ["scripts/**/*.mjs"],
      languageOptions: {
        globals: {
          Buffer: "readonly",
          clearTimeout: "readonly",
          console: "readonly",
          process: "readonly",
          setTimeout: "readonly",
          URL: "readonly",
        },
      },
    },
    {
      files: ["**/*.ts"],
      rules: {
        // We disable this rule here because the template
        // contains some unused examples and variables
        "@typescript-eslint/no-unused-vars": "off",
      },
    },
    {
      files: ["src/**/*.ts"],
      rules: {
        "no-restricted-globals": [
          "error",
          ...SANDBOX_MISSING_GLOBALS.map((name) => ({
            name,
            message: `插件沙箱没有 ${name}：从窗口作用域取，或改走 Zotero API。见 docs/agents/zotero-host-constraints.md「插件沙箱缺失的 Web 全局」。`,
          })),
        ],
      },
    },
    {
      files: ["test/e2e/**/*.ts", "test/e2e-restart/**/*.ts"],
      ignores: ["test/e2e/harness.ts"],
      rules: {
        "no-restricted-syntax": [
          "error",
          {
            selector: "FunctionDeclaration[id.name='until']",
            message:
              "e2e 的等待统一用 `test/e2e/harness` 的 `until`：超时预算用 `timeoutMs` 显式传，不要本地复制一份。",
          },
        ],
      },
    },
  ],
});
