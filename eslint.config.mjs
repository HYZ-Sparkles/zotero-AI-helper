// @ts-check Let TS check this config file

import zotero from "@zotero-plugin/eslint-config";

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
  ],
});
