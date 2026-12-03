#!/usr/bin/env node
/* global console, process */
// 已选方向 A 的可测量验证：读回 runVisualMetrics 的数值，
// 断言对齐、字号、密度、对比度、窄屏与详情态洁净度。
// 只读原型文件，不联网、不写截图。
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const prototypePath = join(here, "preferences-interaction-prototype.html");
const productCssPath = join(here, "..", "addon", "content", "preferences.css");

const checks = [];
const failures = [];

function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail: detail === undefined ? "" : detail });
  if (!ok) failures.push(`${name}${detail ? `：${detail}` : ""}`);
}

if (!existsSync(prototypePath)) {
  console.error(`verify-visual: 缺少被测文件 ${prototypePath}`);
  process.exit(1);
}

const edgeCandidates = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
];
const edge = edgeCandidates.find((candidate) => existsSync(candidate)) ?? null;

function unescapeHtml(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function extractPre(dom, id) {
  const match = dom.match(
    new RegExp(`<pre id="${id}"[^>]*>([\\s\\S]*?)</pre>`),
  );
  if (!match) return null;
  try {
    return JSON.parse(unescapeHtml(match[1]));
  } catch {
    return null;
  }
}

function runEdge(query, label, windowSize = "1100,1600") {
  const profileDir = mkdtempSync(join(tmpdir(), "zah-prefs-visual-"));
  try {
    const url = `${pathToFileURL(prototypePath).href}?${query}`;
    const result = spawnSync(
      edge,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--virtual-time-budget=8000",
        `--user-data-dir=${profileDir}`,
        `--window-size=${windowSize}`,
        "--dump-dom",
        url,
      ],
      {
        encoding: "utf8",
        maxBuffer: 48 * 1024 * 1024,
        windowsHide: true,
        timeout: 120000,
      },
    );
    if (result.error || result.status !== 0) {
      failures.push(
        `${label}：Edge 运行失败 ${result.error?.message ?? result.stderr}`,
      );
      return "";
    }
    return result.stdout;
  } finally {
    try {
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* Edge 子进程偶尔还持有临时 profile，留给系统清理 */
    }
  }
}

const VISUALS = ["a"];
const STATES = ["configured", "long", "detail", "firstRun"];
const runs = {};

if (!edge) {
  check(
    "Edge 可用",
    false,
    `找不到 Microsoft Edge，已尝试：${edgeCandidates.join("、")}`,
  );
} else {
  check("Edge 可用", true, edge);
  for (const visual of VISUALS) {
    for (const state of STATES) {
      const key = `${visual}:${state}`;
      const data = extractPre(
        runEdge(
          `visual=${visual}&state=${state}&visualmetrics=1`,
          `visual:${key}`,
        ),
        "visual-out",
      );
      check(
        `方向 ${visual} 状态 ${state} 有指标`,
        !!data,
        "未找到 #visual-out JSON",
      );
      if (data) runs[key] = data;
    }
    const detailNarrow = extractPre(
      runEdge(
        `visual=${visual}&state=detail&visualmetrics=1&narrow=1`,
        `visual:${visual}:detailNarrow`,
        "480,1600",
      ),
      "visual-out",
    );
    check(
      `方向 ${visual} 详情态窄屏指标可读`,
      !!detailNarrow,
      "未找到 #visual-out JSON",
    );
    if (detailNarrow) runs[`${visual}:detailNarrow`] = detailNarrow;
    const narrow = extractPre(
      runEdge(
        `visual=${visual}&state=configured&visualmetrics=1&narrow=1`,
        `visual:${visual}:narrow`,
        "480,1600",
      ),
      "visual-out",
    );
    check(`方向 ${visual} 窄屏指标可读`, !!narrow, "未找到 #visual-out JSON");
    if (narrow) runs[`${visual}:narrow`] = narrow;
    const pending = extractPre(
      runEdge(
        `visual=${visual}&state=configured&pending=1&visualmetrics=1`,
        `visual:${visual}:pending`,
      ),
      "visual-out",
    );
    check(
      `方向 ${visual} 待保存指标可读`,
      !!pending,
      "未找到 #visual-out JSON",
    );
    if (pending) runs[`${visual}:pending`] = pending;
    const pendingNarrow = extractPre(
      runEdge(
        `visual=${visual}&state=configured&pending=1&visualmetrics=1&narrow=1`,
        `visual:${visual}:pendingNarrow`,
        "480,1600",
      ),
      "visual-out",
    );
    check(
      `方向 ${visual} 待保存窄屏指标可读`,
      !!pendingNarrow,
      "未找到 #visual-out JSON",
    );
    if (pendingNarrow) runs[`${visual}:pendingNarrow`] = pendingNarrow;
  }
}

function pickFetch(layout) {
  if (!layout) return null;
  return {
    width: layout.width,
    measuredWidth: layout.measuredWidth,
    searchCenterX: layout.search?.centerX ?? null,
    searchCenterY: layout.search?.centerY ?? null,
    fetchCenterX: layout.fetch?.centerX ?? null,
    fetchCenterY: layout.fetch?.centerY ?? null,
    centerDelta: layout.centerDelta,
    bottomDelta: layout.bottomDelta,
    heightDelta: layout.heightDelta,
    fetchRightOfSearch: layout.fetchRightOfSearch,
    overflowing: layout.overflowing,
  };
}

function pick(metrics) {
  return {
    width: metrics.width,
    contentWidth: metrics.contentWidth,
    contentRight: metrics.contentRight,
    heads: metrics.heads.map((head) => ({
      title: head.title,
      height: head.height,
      delta: head.delta,
    })),
    rightAxis: metrics.axisBySection.map((section) => ({
      section: section.section,
      rights: section.rights,
    })),
    fontSizes: Array.from(new Set(metrics.fontSizes)).sort((a, b) => a - b),
    minContrast: metrics.minContrast,
    modelRowCount: metrics.modelRowCount,
    modelRowHeight: metrics.modelRowHeight,
    modelRowsIn900: metrics.modelRowsIn900,
    selectShare: metrics.selectShare,
    genParams: metrics.genParams,
    profileBar: metrics.profileBar,
    controlHeight: metrics.controlHeight,
    controlRadius: metrics.controlRadius,
    overflowCount: metrics.overflowing.length,
    overlapCount: metrics.overlapCount,
    spacingOffenders: metrics.spacingOffenders,
  };
}

const report = {};
for (const visual of VISUALS) {
  const daily = runs[`${visual}:configured`];
  const long = runs[`${visual}:long`];
  const detail = runs[`${visual}:detail`];
  const firstRun = runs[`${visual}:firstRun`];
  const narrowRun = runs[`${visual}:narrow`];
  const detailNarrowRun = runs[`${visual}:detailNarrow`];
  const pendingRun = runs[`${visual}:pending`];
  const pendingNarrowRun = runs[`${visual}:pendingNarrow`];
  if (
    !daily ||
    !long ||
    !detail ||
    !firstRun ||
    !narrowRun ||
    !detailNarrowRun ||
    !pendingRun ||
    !pendingNarrowRun
  ) {
    check(`方向 ${visual} 指标齐全`, false);
    continue;
  }
  const wide = daily.widths.find((metrics) => metrics.width === 760);
  const squeezed = daily.widths.find((metrics) => metrics.width === 480);
  const longWide = long.widths.find((metrics) => metrics.width === 760);
  const detailWide = detail.widths.find((metrics) => metrics.width === 760);
  const detailSqueezed = detail.widths.find((metrics) => metrics.width === 480);
  const detailNarrow = detailNarrowRun.widths[0];
  const firstWide = firstRun.widths.find((metrics) => metrics.width === 760);
  const narrow = narrowRun.widths[0];
  const pendingWide = pendingRun.widths.find(
    (metrics) => metrics.width === 760,
  );
  const pendingSqueezed = pendingRun.widths.find(
    (metrics) => metrics.width === 480,
  );
  const pendingNarrow = pendingNarrowRun.widths[0];
  const wideFetch = daily.fetchLayouts?.find((layout) => layout.width === 760);
  const squeezedFetch = daily.fetchLayouts?.find(
    (layout) => layout.width === 480,
  );
  const narrowFetch = narrowRun.fetchLayouts?.[0];
  report[visual] = {
    daily,
    narrowRun,
    wide,
    squeezed,
    narrow,
    longWide,
    detailWide,
    detailSqueezed,
    detailNarrow,
    firstWide,
    pendingRun,
    pendingWide,
    pendingSqueezed,
    pendingNarrow,
    detailIrrelevant: detail.irrelevantActions,
  };

  /* M1 单右轴：控件不越过内容右边缘，且每个容器都有控件贴到内右边缘 */
  for (const [label, metrics] of [
    ["760", wide],
    ["480", squeezed],
  ]) {
    const sections = metrics.axisBySection.map((section) => ({
      section: section.section,
      max: Math.max(...section.rights),
      rights: section.rights,
    }));
    check(
      `方向 ${visual} @${label} 控件不越过内容右边缘`,
      sections.every((entry) => entry.max <= metrics.contentRight + 1),
      JSON.stringify(sections),
    );
    check(
      `方向 ${visual} @${label} 每个容器都有控件贴到内右边缘`,
      sections.every((entry) => entry.max >= metrics.contentRight - 14),
      JSON.stringify(sections),
    );
  }

  /* M2 标题与首控件同轴、工具行高度 */
  check(
    `方向 ${visual} 标题与首控件垂直中心差 ≤1px`,
    wide.heads.every((head) => Math.abs(head.delta ?? 0) <= 1),
    JSON.stringify(wide.heads.map((head) => [head.title, head.delta])),
  );
  check(
    `方向 ${visual} 工具行高度 ≤28px`,
    wide.heads.every((head) => head.height <= 28),
    JSON.stringify(wide.heads.map((head) => [head.title, head.height])),
  );

  /* M3 长短配置名下折行稳定 */
  check(
    `方向 ${visual} 长配置名不改变工具行高度`,
    longWide.heads.length === wide.heads.length &&
      longWide.heads.every(
        (head, index) => head.height === wide.heads[index].height,
      ),
    `${JSON.stringify(longWide.heads.map((head) => head.height))} vs ${JSON.stringify(
      wide.heads.map((head) => head.height),
    )}`,
  );

  /* M4 间距只用 4/8/12/16/24 */
  check(
    `方向 ${visual} 间距全部落在 token 上`,
    wide.spacingOffenders.length === 0 && narrow.spacingOffenders.length === 0,
    [...wide.spacingOffenders, ...narrow.spacingOffenders].join(" | "),
  );

  /* M5 字号档位 */
  const sizes = Array.from(new Set(wide.fontSizes)).sort((a, b) => a - b);
  check(
    `方向 ${visual} 字号档数 ≤4 且最小 ≥12`,
    sizes.length <= 4 && sizes[0] >= 12,
    JSON.stringify(sizes),
  );

  /* M6 对比度 */
  check(
    `方向 ${visual} 正文对比度 ≥4.5:1`,
    wide.minContrast.ratio >= 4.5,
    `${wide.minContrast.ratio} @ ${wide.minContrast.selector}`,
  );

  /* M7 模型行密度 */
  check(
    `方向 ${visual} 模型行高 ≤28px`,
    wide.modelRowHeight !== null && wide.modelRowHeight <= 28,
    String(wide.modelRowHeight),
  );

  /* M8 窄屏（真实 480 视口，媒体查询生效） */
  check(
    `方向 ${visual} @480 无溢出、无重叠`,
    narrow.overflowing.length === 0 && narrow.overlapCount === 0,
    `${narrow.overflowing.join(", ")} / ${narrow.overlaps.join(" / ")}`,
  );
  check(
    `方向 ${visual} @480 当前配置下拉与新增配置同轴`,
    narrow.selectShare === null ||
      (narrow.selectShare <= 1 && narrow.profileBar?.sameRow === true),
    String(narrow.selectShare),
  );
  check(
    `方向 ${visual} @480 模型行不爆高`,
    narrow.modelRowHeight !== null && narrow.modelRowHeight <= 60,
    String(narrow.modelRowHeight),
  );

  /* M8a 拉取按钮只在添加视图的搜索工具行 */
  check(
    `方向 ${visual} 已添加视图没有拉取按钮`,
    daily.addedFetchButtonCount === 0 && narrowRun.addedFetchButtonCount === 0,
    `${daily.addedFetchButtonCount} / ${narrowRun.addedFetchButtonCount}`,
  );
  check(
    `方向 ${visual} 添加视图搜索行只有一套搜索与拉取`,
    [wideFetch, squeezedFetch, narrowFetch].every(
      (layout) =>
        !!layout?.search && !!layout?.fetch && !!layout?.group && !!layout?.row,
    ),
    JSON.stringify([wideFetch, squeezedFetch, narrowFetch]),
  );
  check(
    `方向 ${visual} @760 搜索与拉取同行同高对齐`,
    !!wideFetch &&
      Math.abs(wideFetch.centerDelta) <= 1 &&
      Math.abs(wideFetch.bottomDelta) <= 1 &&
      Math.abs(wideFetch.heightDelta) <= 1 &&
      wideFetch.fetchRightOfSearch >= 8 &&
      Math.abs(wideFetch.fetch.right - wideFetch.contentRight) <= 1,
    JSON.stringify(wideFetch),
  );
  check(
    `方向 ${visual} @480 拉取整行换行、顺序清楚且不横溢`,
    !!narrowFetch &&
      narrowFetch.overflowing.length === 0 &&
      narrowFetch.fetch.left >= narrowFetch.contentLeft - 1 &&
      narrowFetch.fetch.right <= narrowFetch.contentRight + 1 &&
      (narrowFetch.fetch.top >= narrowFetch.search.bottom - 1 ||
        narrowFetch.fetch.left >= narrowFetch.search.right - 1) &&
      Math.abs(narrowFetch.group.left - narrowFetch.contentLeft) <= 1,
    JSON.stringify(narrowFetch),
  );

  /* M8b 待保存模型区只有标题同行提示，没有按钮工具行 */
  for (const [label, metrics] of [
    ["760", pendingWide],
    ["480", pendingSqueezed],
    ["480 视口", pendingNarrow],
  ]) {
    const pendingModel = metrics?.pendingModel;
    check(
      `方向 ${visual} 待保存 @${label} 无拉取按钮和空工具行`,
      !!pendingModel &&
        pendingModel.fetchCount === 0 &&
        pendingModel.toolbarCount === 0 &&
        pendingModel.leftoverCount === 0,
      JSON.stringify(pendingModel),
    );
    check(
      `方向 ${visual} 待保存 @${label} 标题提示可见且同轴`,
      !!pendingModel &&
        pendingModel.noteText === "保存后自动拉取模型" &&
        pendingModel.noteVisible === true &&
        Math.abs(pendingModel.centerDelta ?? 99) <= 1,
      JSON.stringify(pendingModel),
    );
    check(
      `方向 ${visual} 待保存 @${label} 没有额外按钮空行`,
      !!pendingModel &&
        pendingModel.headHeight <= 28 &&
        pendingModel.blockHeight - pendingModel.headHeight <= 16,
      `block=${pendingModel?.blockHeight} / head=${pendingModel?.headHeight}`,
    );
    check(
      `方向 ${visual} 待保存 @${label} 无溢出无重叠`,
      !!metrics &&
        metrics.overflowing.length === 0 &&
        metrics.overlapCount === 0,
      `${metrics?.overflowing.join(", ")} / ${metrics?.overlaps.join(" / ")}`,
    );
  }

  /* M9 详情态洁净 */
  check(
    `方向 ${visual} 详情态没有拉取/新增/切换/删除入口`,
    detail.irrelevantActions.length === 0,
    detail.irrelevantActions.join(", "),
  );

  /* M10 层级可见：详情相对模型列表有缩进 */
  check(
    `方向 ${visual} 详情层有可见缩进`,
    detailWide.detailIndent !== null && detailWide.detailIndent >= 12,
    String(detailWide.detailIndent),
  );

  /* M11 模型详情高级生成参数：展开、摘要、复选框与字段轴 */
  for (const [label, metrics] of [
    ["760", detailWide],
    ["480", detailSqueezed],
    ["480 视口", detailNarrow],
  ]) {
    const gen = metrics?.genParams;
    check(
      `方向 ${visual} 详情高级组 @${label} 存在且展开`,
      !!gen && gen.open === true && gen.summary === "已启用 3 项",
      JSON.stringify(gen),
    );
    check(
      `方向 ${visual} 详情高级组 @${label} 无横溢`,
      !!gen && metrics.overflowing.length === 0,
      metrics?.overflowing.join(", ") || "",
    );
    check(
      `方向 ${visual} 详情高级组 @${label} 复选框尺寸正常`,
      !!gen &&
        gen.checkboxes.length === 3 &&
        gen.checkboxes.every(
          (box) =>
            box.width >= 12 &&
            box.width <= 18 &&
            box.height >= 12 &&
            box.height <= 18 &&
            box.right <= gen.contentRight + 1,
        ),
      JSON.stringify(gen?.checkboxes),
    );
    check(
      `方向 ${visual} 详情高级组 @${label} 数值字段不破右轴`,
      !!gen &&
        gen.values.length === 3 &&
        gen.values.every(
          (field) => field.width >= 100 && field.right <= gen.contentRight + 1,
        ),
      JSON.stringify(gen?.values),
    );
  }

  /* M12 控件尺寸与产品 CSS 同值 */
  check(
    `方向 ${visual} 控件 26px / 圆角 4px`,
    wide.controlHeight === 26 && wide.controlRadius === 4,
    `${wide.controlHeight} / ${wide.controlRadius}`,
  );

  /* 已收敛为 A：默认打开就是选定骨架，没有方向切换条或引导文案 */
  check(
    `方向 ${visual} 没有方向切换条`,
    daily.directionSwitcherCount === 0 && firstRun.directionSwitcherCount === 0,
    `${daily.directionSwitcherCount} / ${firstRun.directionSwitcherCount}`,
  );
  for (const [label, run] of [
    ["日常", daily],
    ["长名", long],
    ["详情", detail],
    ["空配置", firstRun],
    ["窄屏", narrowRun],
  ]) {
    check(
      `方向 ${visual} ${label}态没有旧引导/旧术语`,
      run.guideTermHits.length === 0,
      run.guideTermHits.join(" | "),
    );
    check(
      `方向 ${visual} ${label}态模型区没有重复归属说明`,
      run.scopeTextHits.length === 0,
      run.scopeTextHits.join(" | "),
    );
  }
  check(
    `方向 ${visual} 空配置保持同一套标题行高`,
    firstWide.heads.length === wide.heads.length &&
      firstWide.heads.every((head) => head.height <= 28),
    JSON.stringify(firstWide.heads.map((head) => [head.title, head.height])),
  );
  check(
    `方向 ${visual} 空配置没有无关入口`,
    firstRun.irrelevantActions.length === 0,
    firstRun.irrelevantActions.join(", "),
  );
}

const productCss = existsSync(productCssPath)
  ? readFileSync(productCssPath, "utf8")
  : "";
check(
  "产品 CSS 仍是 26px 控件与 4px 圆角（M12 基准）",
  /height:\s*26px/.test(productCss) && /border-radius:\s*4px/.test(productCss),
  productCssPath,
);

const summary = {
  file: "prototype/preferences-interaction-prototype.html",
  edge,
  visuals: VISUALS,
  checkCount: checks.length,
  metrics: Object.fromEntries(
    Object.entries(report).map(([visual, set]) => [
      visual,
      {
        wide: pick(set.wide),
        narrow: pick(set.narrow),
        addedFetchButtonCount: set.daily.addedFetchButtonCount,
        fetchRow: {
          wide: pickFetch(set.daily.fetchLayouts?.find((l) => l.width === 760)),
          squeezed: pickFetch(
            set.daily.fetchLayouts?.find((l) => l.width === 480),
          ),
          narrow: pickFetch(set.narrowRun.fetchLayouts?.[0]),
        },
        longHeads: set.longWide.heads.map((head) => head.height),
        detailIndent: set.detailWide.detailIndent,
        detailGenParams: {
          wide: set.detailWide.genParams,
          squeezed: set.detailSqueezed.genParams,
          narrow: set.detailNarrow.genParams,
        },
        detailIrrelevantActions: set.detailIrrelevant,
        emptyHeads: set.firstWide.heads.map((head) => [
          head.title,
          head.height,
        ]),
        pendingModel: {
          wide: set.pendingWide.pendingModel,
          squeezed: set.pendingSqueezed.pendingModel,
          narrowViewport: set.pendingNarrow.pendingModel,
        },
      },
    ]),
  ),
  checks,
  failures,
  ok: failures.length === 0,
};

console.log(JSON.stringify(summary, null, 2));
for (const failure of failures) console.error(`verify-visual: ${failure}`);
process.exit(failures.length === 0 ? 0 : 1);
