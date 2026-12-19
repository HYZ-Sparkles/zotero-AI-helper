// e2e 共用探针装置：产品样式表的加载与「探针环境与生产一致」的断言。
// scaffold 只把 `*.test.ts` 当用例，这里的导出不会自成一组测试。
import { until } from "./harness";

const STYLE_LINK = "data-zah-probe";

// 见 docs/agents/zotero-host-constraints.md「强制深色模式」。
const TOOLBAR_THEME_PREF = "browser.theme.toolbar-theme";
const TOOLBAR_THEME_VALUE = { light: 1, dark: 0 } as const;

function addonRef(): string {
  const instance = (Zotero as any).ZoteroAIHelper;
  expect(instance, "插件实例未挂到 Zotero 全局").to.not.equal(undefined);
  return instance.data.config.addonRef;
}

/**
 * 把 `addon/content/sidebar/` 下的产品样式表挂进探针文档，等每张表的 `load`。
 * 同一张表在一个文档里只挂一次，多个用例文件共用同一批 `<link>`。
 */
export async function ensureStyles(
  doc: Document,
  sheets: string[],
): Promise<void> {
  const ref = addonRef();
  await Promise.all(
    sheets.map((sheet) => {
      if (doc.querySelector(`link[${STYLE_LINK}="${sheet}"]`)) {
        return Promise.resolve();
      }
      const link = doc.createElement("link");
      link.rel = "stylesheet";
      link.href = `chrome://${ref}/content/sidebar/${sheet}`;
      link.setAttribute(STYLE_LINK, sheet);
      return new Promise<void>((resolve) => {
        link.addEventListener("load", () => resolve(), { once: true });
        link.addEventListener("error", () => resolve(), { once: true });
        doc.documentElement!.append(link);
      });
    }),
  );
}

/** 摘掉探针挂上去的产品样式表，用例文件收尾时把主窗口还原。 */
export function removeProbeStyles(doc: Document): void {
  for (const link of Array.from<Element>(
    doc.querySelectorAll(`link[${STYLE_LINK}]`),
  )) {
    link.remove();
  }
}

export type ProbeColorScheme = "light" | "dark";

function viewOf(doc: Document): Window {
  const view = doc.defaultView;
  expect(view, "探针文档没有 defaultView，读不到媒体查询").to.not.equal(null);
  return view!;
}

function prefersDark(doc: Document): boolean {
  const query = viewOf(doc).matchMedia("(prefers-color-scheme: dark)");
  expect(query, "读不到 prefers-color-scheme 的媒体查询").to.not.equal(null);
  return query!.matches;
}

function computedProperty(doc: Document, property: string): string {
  const style = viewOf(doc).getComputedStyle(doc.documentElement!);
  expect(style, "取不到探针文档的计算样式").to.not.equal(null);
  return style!.getPropertyValue(property).trim();
}

export interface ColorSchemeOverride {
  /** 恢复原 pref，等媒体查询与计算值回到原值。 */
  restore(): Promise<void>;
}

export interface ColorSchemeTarget {
  /** 随 `prefers-color-scheme` 翻转的自定义属性名与目标值。 */
  property: string;
  value: string;
}

/** 强制探针文档的 `prefers-color-scheme`，等计算值真的翻到目标；时序见 docs/agents/zotero-host-constraints.md「平滑滚动与 reduced-motion」。 */
export async function setColorScheme(
  doc: Document,
  scheme: ProbeColorScheme,
  target: ColorSchemeTarget,
): Promise<ColorSchemeOverride> {
  const wantDark = scheme === "dark";
  const originalPref = Services.prefs.prefHasUserValue(TOOLBAR_THEME_PREF)
    ? Services.prefs.getIntPref(TOOLBAR_THEME_PREF)
    : null;
  const originalMatches = prefersDark(doc);
  const originalValue = computedProperty(doc, target.property);
  Services.prefs.setIntPref(TOOLBAR_THEME_PREF, TOOLBAR_THEME_VALUE[scheme]);
  await until(
    () =>
      prefersDark(doc) === wantDark &&
      computedProperty(doc, target.property) === target.value,
    `强制 ${scheme} 后 prefers-color-scheme 没有翻转（当前 matches=${prefersDark(doc)}，${target.property}=${computedProperty(doc, target.property)}）`,
  );
  return {
    async restore() {
      if (originalPref === null) {
        Services.prefs.clearUserPref(TOOLBAR_THEME_PREF);
      } else {
        Services.prefs.setIntPref(TOOLBAR_THEME_PREF, originalPref);
      }
      await until(
        () =>
          prefersDark(doc) === originalMatches &&
          computedProperty(doc, target.property) === originalValue,
        `还原 pref 后 prefers-color-scheme 没有回到原值（当前 matches=${prefersDark(doc)}，${target.property}=${computedProperty(doc, target.property)}）`,
      );
    },
  };
}

export interface ProbeEnvironment {
  /** 必须已经生效的产品样式表文件名（`addon/content/sidebar/` 下）。 */
  sheets: string[];
  /** 探针文档必须处在的 `prefers-color-scheme` 档位；不给就不查媒体查询。 */
  colorScheme?: ProbeColorScheme;
  /** 探针宽度档位与承载它的两个元素；不给就不量宽度。 */
  width?: { expected: number; host: HTMLElement; thread: HTMLElement };
}

/** 环境与生产对齐：标准模式、产品样式表真的生效、（可选）宽度就是目标档位。 */
export function expectProbeEnvironment(
  doc: Document,
  environment: ProbeEnvironment,
): void {
  expect(
    doc.compatMode,
    `探针文档不是标准模式：compatMode=${doc.compatMode}`,
  ).to.equal("CSS1Compat");
  for (const sheet of environment.sheets) {
    const loaded = Array.from(doc.styleSheets).find((candidate) =>
      (candidate.href ?? "").endsWith(`/content/sidebar/${sheet}`),
    );
    expect(loaded, `产品样式表 ${sheet} 未载入：主窗口里找不到它`).to.not.equal(
      undefined,
    );
    expect(
      loaded!.cssRules.length,
      `${sheet} 没有生效：读不到任何规则`,
    ).to.be.above(0);
  }
  if (environment.colorScheme) {
    const dark = prefersDark(doc);
    expect(
      dark,
      `探针文档的 prefers-color-scheme 不是 ${environment.colorScheme}：matches=${dark}`,
    ).to.equal(environment.colorScheme === "dark");
  }
  const width = environment.width;
  if (!width) {
    return;
  }
  expect(
    width.host.clientWidth,
    `探针宽度不是目标档位：host.clientWidth=${width.host.clientWidth} 目标=${width.expected}`,
  ).to.equal(width.expected);
  const threadWidth = Math.round(width.thread.getBoundingClientRect().width);
  expect(
    threadWidth,
    `对话区没有铺满探针宽度：${threadWidth} 目标=${width.expected}`,
  ).to.equal(width.expected);
}
