import { readFileSync } from "node:fs";
import { URL, fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(
  fileURLToPath(
    new URL("../../addon/content/sidebar/base.css", import.meta.url),
  ),
  "utf8",
);

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
}

describe("S2-9.4 侧边栏滚动隔离（base.css）", () => {
  it("最外层 .zah-section 建立受高度约束的 flex 列链", () => {
    const body = ruleBody("item-pane-custom-section.zah-section");
    expect(body).toMatch(/display:\s*flex\s*;/);
    expect(body).toMatch(/flex-direction:\s*column\s*;/);
    expect(body).toMatch(/height:\s*100%\s*;/);
    expect(body).toMatch(/flex-shrink:\s*0\s*;/);
    expect(body).toMatch(/min-height:\s*0\s*;/);
    expect(body).toMatch(/overflow:\s*hidden\s*;/);
  });

  it("最外层 .zah-section 的宽度不看内容（见台账「自定义 section 的宽度被内容撑开」）", () => {
    expect(
      ruleBody("item-pane-custom-section.zah-section"),
      "section 缺少 inline 轴尺寸容纳：宽表格会把整条链撑得比上下文面板宽",
    ).toMatch(/contain:\s*inline-size\s*;/);
  });

  it("overscroll-behavior:contain 覆盖 .zah-thread 之外至少两处", () => {
    const contain = /overscroll-behavior:\s*contain\s*;/;
    expect(ruleBody(".zah-thread")).toMatch(contain);
    const covered = [
      "item-pane-custom-section.zah-section",
      ".zah-sidebar",
      ".zah-thread-wrap",
      ".zah-composer",
    ].filter((selector) => contain.test(ruleBody(selector)));
    expect(covered.length).toBeGreaterThanOrEqual(2);
  });

  it("不隐藏兄弟 section，规则均以 .zah-section / .zah- 限定", () => {
    expect(css).not.toMatch(/display:\s*none|visibility:\s*hidden/);
    const ruleStarts = css
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.endsWith("{"))
      .map((line) => line.slice(0, -1).trim());
    for (const start of ruleStarts) {
      expect(
        start.startsWith(".zah-") ||
          start.startsWith("item-pane-custom-section.zah-section") ||
          start.startsWith(">") ||
          start.startsWith(",") ||
          start.startsWith("@"),
      ).toBe(true);
    }
  });
});
