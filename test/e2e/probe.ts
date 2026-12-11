// e2e 共用探针装置：产品样式表的加载与「探针环境与生产一致」的断言。
// scaffold 只把 `*.test.ts` 当用例，这里的导出不会自成一组测试。

const STYLE_LINK = "data-zah-probe";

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

export interface ProbeEnvironment {
  /** 必须已经生效的产品样式表文件名（`addon/content/sidebar/` 下）。 */
  sheets: string[];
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
