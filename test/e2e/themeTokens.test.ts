// e2e #113：侧边栏 tokens 样式表在浅色与深色媒体查询下的计算值。
import {
  ensureStyles,
  expectProbeEnvironment,
  setColorScheme,
  type ProbeColorScheme,
} from "./probe";

const STYLE_SHEETS = ["tokens.css"];

/** 期望值是 `addon/content/sidebar/tokens.css` 里的字面量。 */
const EXPECTED_TOKENS: Record<ProbeColorScheme, Record<string, string>> = {
  light: {
    "--zah-bg": "#ffffff",
    "--zah-text": "#1c1c1c",
    "--zah-accent": "#2f5ec4",
    "--zah-on-accent": "#ffffff",
  },
  dark: {
    "--zah-bg": "#1e1e1e",
    "--zah-text": "#e8e8e8",
    "--zah-accent": "#7aa7ff",
    "--zah-on-accent": "#111111",
  },
};

function computedTokens(
  doc: Document,
  names: string[],
): Record<string, string> {
  const style = doc.defaultView!.getComputedStyle(doc.documentElement!);
  expect(style, "取不到探针文档的计算样式").to.not.equal(null);
  return Object.fromEntries(
    names.map((name) => [name, style!.getPropertyValue(name).trim()]),
  );
}

describe("#113 侧边栏 tokens 的浅色与深色计算值", function () {
  this.timeout(30000);

  let win: any;

  before(async function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    await ensureStyles(win.document, STYLE_SHEETS);
  });

  for (const scheme of ["light", "dark"] as const) {
    const label = scheme === "dark" ? "深色" : "浅色";
    it(`${label}下背景、正文、强调色与 --zah-on-accent 的计算值`, async function () {
      const doc: Document = win.document;
      const expected = EXPECTED_TOKENS[scheme];
      const override = await setColorScheme(doc, scheme, {
        property: "--zah-bg",
        value: expected["--zah-bg"],
      });
      try {
        expectProbeEnvironment(doc, {
          sheets: STYLE_SHEETS,
          colorScheme: scheme,
        });
        expect(
          computedTokens(doc, Object.keys(expected)),
          `${label}下的 token 计算值与 tokens.css 的字面量不一致`,
        ).to.deep.equal(expected);
      } finally {
        await override.restore();
      }
    });
  }
});
