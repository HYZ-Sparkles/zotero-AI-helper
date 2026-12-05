import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { URL, fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const localeRoot = fileURLToPath(
  new URL("../../addon/locale/", import.meta.url),
);
const locales = ["zh-CN", "en-US"] as const;

function ftlNames(locale: string): string[] {
  return readdirSync(join(localeRoot, locale))
    .filter((name) => name.endsWith(".ftl"))
    .sort();
}

function messageIds(locale: string, file: string): string[] {
  const text = readFileSync(join(localeRoot, locale, file), "utf8");
  return [...text.matchAll(/^([A-Za-z0-9-]+)\s*=/gm)].map((m) => m[1]);
}

function missingFrom(ids: string[], other: string[]): string[] {
  return ids.filter((id) => !other.includes(id));
}

describe("locale 键集合一致", () => {
  it("两种语言的 .ftl 文件名相同", () => {
    expect(ftlNames("en-US"), "en-US 缺少文件").toEqual(ftlNames("zh-CN"));
  });

  for (const file of ftlNames("zh-CN")) {
    it(`${file}：en-US 与 zh-CN 的消息 id 相同`, () => {
      const zh = messageIds("zh-CN", file);
      const en = messageIds("en-US", file);
      expect(missingFrom(zh, en), `en-US/${file} 缺少`).toEqual([]);
      expect(missingFrom(en, zh), `zh-CN/${file} 缺少`).toEqual([]);
    });
  }
});
