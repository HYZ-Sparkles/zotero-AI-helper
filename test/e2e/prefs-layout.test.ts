// e2e：真实主窗口里量偏好面板 select 宽度与模型清单首屏，样式取自产品 preferences.css。
import {
  MODEL_TEST_STATUS_ID,
  FETCH_MODELS_BUTTON_ID,
  MODEL_VIEW_LIST_ID,
  mountModelWorkspace,
} from "../../src/modules/prefs/modelWorkspace";
import { MODEL_PAGE_SIZE } from "../../src/modules/prefs/modelList";
import { mountProfilesEditor } from "../../src/modules/prefs/profilesEditor";
import { SavedRevisions } from "../../src/modules/prefs/savedConfig";
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
  PROFILES_SCHEMA_VERSION,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import { encryptKey } from "../../src/modules/profiles/secrets";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import type { Transport } from "../../src/modules/pipeline/transport";
import { until } from "./harness";
import { rowAction } from "./modelWorkspaceProbe";

const XHTML_NS = "http://www.w3.org/1999/xhtml";

function pluginAddonRef(): string {
  const instance = (Zotero as any).ZoteroAIHelper;
  expect(instance, "插件实例未挂到 Zotero 全局").to.exist;
  return instance.data.config.addonRef;
}

async function loadPrefsCss(doc: Document): Promise<HTMLLinkElement> {
  const href = `chrome://${pluginAddonRef()}/content/preferences.css`;
  const cssText = String(await Zotero.File.getResourceAsync(href));
  const selectRule =
    cssText.match(
      /\.zah-pref-input,[\s\S]*?\.zah-pref-select\s*\{[^}]*\}/,
    )?.[0] ?? "";
  expect(selectRule, "产品 CSS 缺少 .zah-pref-select 规则").to.contain(
    ".zah-pref-select",
  );
  expect(selectRule, "产品 CSS 缺少宽度规则").to.contain("width: 100%");
  expect(selectRule, "产品 CSS 缺少最小宽度规则").to.contain("min-width: 0");

  const link = doc.createElement("link") as HTMLLinkElement;
  link.rel = "stylesheet";
  link.href = href;
  link.setAttribute("data-zah-prefs-layout", "1");
  await new Promise<void>((resolve, reject) => {
    link.addEventListener("load", () => resolve(), { once: true });
    link.addEventListener(
      "error",
      () => reject(new Error(`产品 CSS 加载失败：${href}`)),
      { once: true },
    );
    doc.documentElement!.append(link);
  });
  expect(link.sheet, "产品 CSS 未在主窗口生效").to.exist;
  await Zotero.Promise.delay(100);
  return link;
}

/**
 * 真实偏好窗口 `preferences.xhtml` 声明的 Zotero 的基础样式表。探针只带产品 CSS 时，
 * Zotero 对原生控件的规则全部缺席（如 `chrome://zotero-platform` 的
 * `button { height: 28px }`），按钮会随折行内容撑高，副行溢出量不到。
 */
const HOST_BASE_STYLESHEETS = [
  "chrome://global/skin/global.css",
  "chrome://zotero-platform/content/preferences.css",
  "chrome://zotero/skin/preferences.css",
  "chrome://zotero/skin/zotero.css",
  "chrome://zotero-platform/content/overlay.css",
  "chrome://zotero-platform-version/content/style.css",
];

let hostBaseStyles: Promise<string[]> | null = null;

function loadHostBaseStyles(): Promise<string[]> {
  hostBaseStyles ??= Promise.all(
    HOST_BASE_STYLESHEETS.map((href) =>
      Zotero.File.getResourceAsync(href).then(String),
    ),
  );
  return hostBaseStyles;
}

/** 按真实文档的声明顺序注入，产品 CSS 随后追加，同特异性下产品规则仍胜出。 */
async function applyHostBaseStyles(doc: Document): Promise<void> {
  const texts = await loadHostBaseStyles();
  for (const [index, text] of texts.entries()) {
    const style = doc.createElementNS(XHTML_NS, "style") as HTMLElement;
    style.setAttribute("data-zah-host-base", HOST_BASE_STYLESHEETS[index]);
    style.textContent = text;
    doc.documentElement!.append(style);
  }
}

interface PrefsProbe {
  host: HTMLElement;
  selects: HTMLSelectElement[];
}

function mountPrefsProbe(win: any): PrefsProbe {
  const doc: Document = win.document;
  const host = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
  host.id = "zah-prefs-layout-probe";
  host.style.cssText =
    "position:fixed;top:0;left:-2000px;width:480px;height:600px;";

  const groupbox = doc.createElementNS(XHTML_NS, "groupbox") as HTMLElement;
  groupbox.style.display = "block";
  const profileSlot = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
  profileSlot.id = "zah-profile-slot";
  const models = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
  models.id = "zah-models-slot";

  const labels = ["当前配置", "接口地址", "当前默认模型"];
  for (const text of labels) {
    const field = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    field.className = "zah-profile-field";
    const label = doc.createElementNS(XHTML_NS, "label") as HTMLLabelElement;
    label.className = "zah-pref-label zah-select-label";
    const span = doc.createElementNS(XHTML_NS, "span") as HTMLElement;
    span.textContent = text;
    const select = doc.createElementNS(XHTML_NS, "select") as HTMLSelectElement;
    select.className = "zah-pref-select";
    label.append(span, select);
    field.append(label);
    profileSlot.append(field);
  }

  groupbox.append(profileSlot, models);
  host.append(groupbox);
  doc.documentElement!.append(host);
  return {
    host,
    selects: Array.from(
      host.querySelectorAll<HTMLSelectElement>(".zah-pref-select"),
    ),
  };
}

describe("偏好面板布局", function () {
  this.timeout(30000);

  let win: any;
  let styleLink: HTMLLinkElement | null = null;
  let host: HTMLElement | null = null;
  let original: ProfilesDocument | null = null;
  let document: ProfilesDocument = {
    schemaVersion: PROFILES_SCHEMA_VERSION,
    profiles: [],
    models: {},
  };
  let originalLastProfileId = "";
  let profileId = "";

  before(async function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    styleLink = await loadPrefsCss(win.document);
    original = await readProfiles();
    originalLastProfileId = readLastProfileId();

    const profile = createProfile({
      name: "布局探针",
      baseURL: "http://127.0.0.1:8787/v1",
      keyCipher: (await encryptKey("seam2-layout-key")).keyCipher,
    });
    document = upsertProfile(emptyProfilesDocument(), profile);
    document = upsertModel(
      document,
      profile.id,
      createModel({
        modelName: "agi-tongji-edu/DeepSeek-V4.1-Flash-probe-long",
        displayName: "DeepSeek V4.1 Flash",
        contextWindow: 512000,
        multimodal: true,
        isDefault: true,
      }),
    );
    document = upsertModel(
      document,
      profile.id,
      createModel({
        modelName: "probe-beta",
        displayName: "布局探针 Beta",
      }),
    );
    await writeProfiles(document);
    writeLastProfileId(profile.id);
    profileId = profile.id;
  });

  after(async function () {
    styleLink?.remove();
    styleLink = null;
    if (original) {
      await writeProfiles(original);
      writeLastProfileId(originalLastProfileId);
    }
  });

  afterEach(function () {
    host?.remove();
    host = null;
  });

  it("真实 CSS 下空 select 仍带标签且不塌缩", function () {
    const probe = mountPrefsProbe(win);
    host = probe.host;
    expect(probe.selects, "未构造出偏好面板 select").to.have.lengthOf(3);

    for (const select of probe.selects) {
      const label = select.closest("label");
      expect(label, "select 缺少 label").to.exist;
      expect(label!.textContent?.trim()).to.not.equal("");
      expect(label!.clientWidth, "label 不可见").to.be.above(0);
      expect(label!.getBoundingClientRect().height, "label 无高度").to.be.above(
        0,
      );
      expect(select.options.length, "空列表固件被填充").to.equal(0);
      expect(select.clientWidth, "空 select 塌缩为 0 宽").to.be.above(0);
      expect(
        parseFloat(win.getComputedStyle(select).width),
        "产品宽度规则未生效",
      ).to.be.above(100);
      expect(win.getComputedStyle(select).boxSizing).to.equal("border-box");
      expect(select.hidden, "select 被隐藏").to.equal(false);
    }
  });

  it("产品模型清单首屏只渲染 20 行", async function () {
    const doc: Document = win.document;
    const root = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    root.id = "zah-prefs-model-layout-probe";
    root.style.cssText =
      "position:fixed;top:0;left:-2000px;width:620px;height:600px;";
    host = root;

    const models = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    models.id = "zah-models-slot";
    const status = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    status.id = MODEL_TEST_STATUS_ID;
    status.className = "zah-pref-status";
    root.append(models, status);
    doc.documentElement!.append(root);

    const transport: Transport = async (url) => {
      expect(url).to.contain("/models");
      return new Response(
        JSON.stringify({
          data: Array.from({ length: 25 }, (_, index) => ({
            id: `seam2-model-${index + 1}`,
            object: "model",
          })),
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    mountModelWorkspace(win as Window, {
      profileId: () => profileId,
      creating: () => false,
      document: () => document,
      dirty: () => false,
      revisions: new SavedRevisions(),
      transport,
    });

    const rows = () =>
      Array.from<HTMLElement>(root.querySelectorAll(".zah-model-row"));
    // 拉取按钮只在添加视图里；模型清单也只在添加视图里渲染。
    (doc.getElementById(MODEL_VIEW_LIST_ID) as HTMLButtonElement).click();
    (doc.getElementById(FETCH_MODELS_BUTTON_ID) as HTMLButtonElement).click();
    await until(
      () => rows().length === MODEL_PAGE_SIZE,
      `模型清单首屏渲染 ${MODEL_PAGE_SIZE} 行`,
    );

    expect(MODEL_PAGE_SIZE).to.equal(20);
    expect(rows(), "首屏行数不等于分页大小").to.have.lengthOf(MODEL_PAGE_SIZE);
    expect(root.querySelector(".zah-model-count")?.textContent).to.contain(
      "共 25 个",
    );
    expect(root.querySelector(".zah-pager span")?.textContent).to.equal(
      "1 / 2",
    );
    expect(rows()[0]?.clientWidth, "模型行不可见").to.be.above(0);
  });

  it("圆点颜色随验证状态变化：未验证、测试中、通过、失败四态各不相同", async function () {
    const doc: Document = win.document;
    expect(
      doc.compatMode,
      `探针文档不是标准模式：compatMode=${doc.compatMode}`,
    ).to.equal("CSS1Compat");
    expect(
      win
        .getComputedStyle(doc.documentElement!)
        .getPropertyValue("--zah-dot-unverified")
        .trim(),
      "产品样式表的圆点变量未在主窗口生效",
    ).to.not.equal("");

    const pending: Array<() => void> = [];
    const transport: Transport = async (url, init) => {
      const headers = { "content-type": "application/json" };
      if (url.endsWith("/models")) {
        return new Response(JSON.stringify({ object: "list", data: [] }), {
          status: 200,
          headers,
        });
      }
      const body = JSON.parse(init.body as string);
      if (body.model === "probe-beta") {
        await new Promise<void>((resolve) => pending.push(resolve));
        return new Response(
          JSON.stringify({ error: { message: "invalid_request_error" } }),
          { status: 400, headers },
        );
      }
      return new Response(
        JSON.stringify({
          id: "chatcmpl-dot-probe",
          object: "chat.completion",
          model: body.model,
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "OK" },
              finish_reason: "stop",
            },
          ],
        }),
        { status: 200, headers },
      );
    };

    const root = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    root.id = "zah-prefs-dot-probe";
    root.style.cssText =
      "position:fixed;top:0;left:-2000px;width:620px;height:600px;";
    host = root;
    const models = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    models.id = "zah-models-slot";
    const status = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    status.id = MODEL_TEST_STATUS_ID;
    status.className = "zah-pref-status";
    root.append(models, status);
    doc.documentElement!.append(root);

    const workspace = mountModelWorkspace(win as Window, {
      profileId: () => profileId,
      creating: () => false,
      document: () => document,
      dirty: () => false,
      revisions: new SavedRevisions(),
      transport,
    });

    const rowOf = (name: string) =>
      Array.from<HTMLElement>(
        models.querySelectorAll(".zah-model-added-row"),
      ).find((row) => (row.textContent ?? "").includes(name))!;
    const verifyState = (name: string) => rowOf(name).dataset.verifyState;
    /** 期望值是 preferences.css 里 --zah-dot-* 的字面量。 */
    const expectDotColor = async (name: string, expected: string) => {
      await until(
        () =>
          parseColor(
            styleOf(rowOf(name).querySelector<HTMLElement>(".zah-dot")!)
              .backgroundColor,
          )
            .slice(0, 3)
            .join(",") === expected,
        `${name} 的圆点颜色变为 rgb(${expected})`,
      );
    };

    const seed = "DeepSeek V4.1 Flash";
    await expectDotColor(seed, "184,180,177");
    await expectDotColor("布局探针 Beta", "184,180,177");

    rowAction(rowOf("布局探针 Beta"), "test").click();
    await until(
      () => verifyState("布局探针 Beta") === "testing",
      "圆点转测试中",
    );
    await expectDotColor("布局探针 Beta", "47,94,196");
    await until(() => pending.length === 1, "测试请求已发出");
    pending.shift()!();
    await until(() => verifyState("布局探针 Beta") === "failed", "圆点转失败");
    await expectDotColor("布局探针 Beta", "179,55,43");

    rowAction(rowOf(seed), "test").click();
    await until(() => verifyState(seed) === "verified", "圆点转已验证");
    await expectDotColor(seed, "43,122,75");
    workspace.dispose();
  });

  /** 视觉方向 A 的标签列宽：控件从 96px + 8px 间隙处起排。 */
  const LABEL_COL = 96;
  const LABEL_GAP = 8;
  const CONTROL_H = 26;
  const CONTROL_H_SM = 24;
  const MODEL_ROW_H = 55;
  const MODEL_ROW_SINGLE_LINE_H = 48;
  // 图标按钮宽 26px、四列 + 3 个 4px 间隙 = 116px。
  const ICON_BTN = 26;
  const ICON_COLUMNS = ["default", "test", "edit", "remove"];
  const FONT_STEPS = [12, 13, 14, 15];

  const LONG_PROFILE_NAME = "布局探针超长供应商配置名称用于测量换行与完整可见";
  const LONG_MODEL_NAME = "布局探针超长模型显示名用于测量换行与完整可见性";
  // 三档宽度下都超出可用宽度：必须靠省略号截断，而不是把操作区挤走。
  const LONG_ADDED_NAME = `${LONG_MODEL_NAME}${LONG_MODEL_NAME}${LONG_MODEL_NAME}`;
  const LONG_LIST_NAME = "布局探针模型清单超长模型显示名用于测量换行";

  interface PaneFrame {
    frame: any;
    win: any;
    doc: Document;
    root: HTMLElement;
    profileSlot: HTMLElement;
    models: HTMLElement;
    close(): void;
  }

  function htmlDiv(
    doc: Document,
    id?: string,
    className?: string,
  ): HTMLElement {
    const element = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    if (id) {
      element.id = id;
    }
    if (className) {
      element.className = className;
    }
    return element;
  }

  /**
   * 真实偏好面板的 DOM 骨架放进指定宽度的 iframe：媒体查询按 iframe 视口求值，
   * 三档宽度量到的就是真实 CSS 在真实视口语义下的结果。
   */
  async function openPaneFrame(width: number): Promise<PaneFrame> {
    const hostWin: any = Zotero.getMainWindow();
    const frame = hostWin.document.createElementNS(
      XHTML_NS,
      "iframe",
    ) as HTMLIFrameElement;
    // 真实偏好面板是带 DOCTYPE 的 XHTML（标准模式）；about:blank 没有 DOCTYPE，
    // 是怪异模式。部分构建忽略 XHTML iframe 的 srcdoc，探针会停在 about:blank；
    // 用 DOM 写入带 DOCTYPE 的文档，无论哪种构建都走同一条路径落到标准模式。
    frame.setAttribute("src", "about:blank");
    frame.setAttribute(
      "style",
      `position:fixed;top:0;left:-4000px;width:${width}px;height:1600px;border:0;`,
    );
    hostWin.document.documentElement.append(frame);
    await until(
      () => !!frame.contentWindow?.document?.body,
      `${width}px about:blank 就绪`,
    );
    const blankDoc = frame.contentWindow!.document;
    blankDoc.open();
    blankDoc.write("<!DOCTYPE html><html><head></head><body></body></html>");
    blankDoc.close();
    // doc.write 会替换文档身份：文档身份连续稳定后才建 DOM。
    let stable: Document | null = null;
    let stablePolls = 0;
    await until(() => {
      const current: Document | undefined = frame.contentWindow?.document;
      if (current && current.body && current === stable) {
        stablePolls += 1;
        return stablePolls >= 3 && frame.contentWindow!.innerWidth === width;
      }
      stable = current ?? null;
      stablePolls = 0;
      return false;
    }, `${width}px 探针视口就绪`);
    const win = frame.contentWindow!;
    const doc: Document = win.document;
    expect(
      doc.compatMode,
      `${width}px 探针文档不是标准模式：compatMode=${doc.compatMode}`,
    ).to.equal("CSS1Compat");
    doc.body!.style.margin = "0";
    await applyHostBaseStyles(doc);
    await loadPrefsCss(doc);

    const root = htmlDiv(doc, "zah-prefs-width-probe");
    const profileSlot = htmlDiv(doc, "zah-profile-slot");
    const models = htmlDiv(doc, "zah-models-slot");
    const status = htmlDiv(doc, MODEL_TEST_STATUS_ID, "zah-pref-status");
    root.append(profileSlot, models, status);
    doc.body!.append(root);
    return {
      frame,
      win,
      doc,
      root,
      profileSlot,
      models,
      close() {
        frame.remove();
      },
    };
  }

  function styleOf(element: Element): CSSStyleDeclaration {
    const win = element.ownerDocument!.defaultView as any;
    return win.getComputedStyle(element);
  }

  function rectOf(element: Element): DOMRect {
    return element.getBoundingClientRect();
  }

  /**
   * 控件列的起点：控件外边距盒的左边。真实偏好窗口的 Zotero 样式表给 input
   * `margin: 2px 4px`、select `margin: 5px 2px 3px`，边框盒会再偏 2～4px，
   * 靠外边距盒才对得上“标签列 + 间隙”这条列线。
   */
  function controlColumnLeft(element: HTMLElement): number {
    return (
      rectOf(element).left - parseFloat(styleOf(element).marginInlineStart)
    );
  }

  function isVisible(element: Element): boolean {
    const node = element as HTMLElement;
    if (node.hidden || node.getClientRects().length === 0) {
      return false;
    }
    const style = styleOf(node);
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      rectOf(node).width > 0 &&
      rectOf(node).height > 0
    );
  }

  function visibleControls(root: ParentNode): HTMLElement[] {
    return Array.from<HTMLElement>(
      root.querySelectorAll("button, input, select, textarea"),
    ).filter(isVisible);
  }

  const BOXED_CONTROL =
    ".zah-pref-input, .zah-pref-select, .zah-pref-button, .zah-pref-save, .zah-model-search, .zah-model-view, .zah-icon-btn";

  /** 有固定高度的盒式控件；文字按钮（链接、模型名）与复选框不参与高度判定。 */
  function isBoxedControl(element: HTMLElement): boolean {
    return element.matches(BOXED_CONTROL) || !!element.closest(".zah-pager");
  }

  function describeElement(element: Element): string {
    const text = (element.textContent ?? "").trim().replace(/\s+/g, " ");
    const tag = element.tagName.toLowerCase();
    return text ? `${tag}「${text.slice(0, 16)}」` : tag;
  }

  /** 控件两两重叠：父子关系不算重叠（label 包着控件是既有结构）。 */
  function overlappingPairs(elements: Element[]): string[] {
    const found: string[] = [];
    for (let i = 0; i < elements.length; i += 1) {
      for (let j = i + 1; j < elements.length; j += 1) {
        const left = elements[i];
        const right = elements[j];
        if (left.contains(right) || right.contains(left)) {
          continue;
        }
        const a = rectOf(left);
        const b = rectOf(right);
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlapX > 1 && overlapY > 1) {
          found.push(`${describeElement(left)} × ${describeElement(right)}`);
        }
      }
    }
    return found;
  }

  function fieldOf(
    root: ParentNode,
    labelText: string,
  ): HTMLElement | undefined {
    return Array.from<HTMLElement>(
      root.querySelectorAll(".zah-pref-field, .zah-profile-field"),
    ).find(
      (node) =>
        (node.querySelector(".zah-pref-label span")?.textContent ?? "") ===
        labelText,
    );
  }

  function controlOf(root: ParentNode, labelText: string): HTMLElement {
    const field = fieldOf(root, labelText);
    expect(field, `缺少「${labelText}」字段`).to.exist;
    const control = field!.querySelector<HTMLElement>(
      "input, select, textarea, .zah-pref-actions",
    );
    expect(control, `「${labelText}」字段没有控件`).to.exist;
    return control!;
  }

  function labelTextOf(root: ParentNode, labelText: string): HTMLElement {
    const field = fieldOf(root, labelText);
    expect(field, `缺少「${labelText}」字段`).to.exist;
    const text = field!.querySelector<HTMLElement>(".zah-pref-label > span");
    expect(text, `「${labelText}」字段缺少标签文字`).to.exist;
    return text!;
  }

  /** 标签文字自身的行盒矩形：排除 padding，才能判断它与控件是否同轴。 */
  function textRectOf(element: Element): DOMRect {
    const doc = element.ownerDocument!;
    const range = doc.createRange();
    range.selectNodeContents(element);
    const rect = range.getBoundingClientRect();
    range.detach();
    return rect;
  }

  function buttonOf(root: ParentNode, text: string): HTMLButtonElement {
    const found = Array.from<HTMLButtonElement>(
      root.querySelectorAll("button"),
    ).find((button) => (button.textContent ?? "").trim() === text);
    expect(found, `缺少「${text}」按钮`).to.exist;
    return found!;
  }

  /** 产品样式表里是否有一条 :focus / :focus-visible 规则命中这个控件（或其所在行）。 */
  function focusRuleCovers(pane: PaneFrame, element: HTMLElement): boolean {
    const link = pane.doc.querySelector<HTMLLinkElement>(
      'link[data-zah-prefs-layout="1"]',
    );
    const sheet = link?.sheet as CSSStyleSheet | null;
    if (!sheet) {
      return false;
    }
    const matches = (selector: string) => {
      try {
        return element.matches(selector) || !!element.closest(selector);
      } catch {
        return false;
      }
    };
    const walk = (rules: CSSRuleList): boolean => {
      for (const rule of Array.from(rules)) {
        const style = rule as CSSStyleRule;
        const selectorText = style.selectorText ?? "";
        if (selectorText && /:focus/.test(selectorText)) {
          const shadow = style.style?.boxShadow ?? "";
          if (shadow && shadow !== "none") {
            for (const part of selectorText.split(",")) {
              const selector = part.trim();
              if (!/:focus/.test(selector)) {
                continue;
              }
              const base = selector
                .replace(/:focus(-visible|-within)?/g, "")
                .trim();
              if (base && matches(base)) {
                return true;
              }
            }
          }
          continue;
        }
        const group = rule as CSSGroupingRule;
        if (group.cssRules && walk(group.cssRules)) {
          return true;
        }
      }
      return false;
    };
    return walk(sheet.cssRules);
  }

  function parseColor(text: string): [number, number, number, number] {
    const match = text.match(
      /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)/,
    );
    if (!match) {
      return [0, 0, 0, 0];
    }
    return [
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
      match[4] === undefined ? 1 : Number(match[4]),
    ];
  }

  function luminance([r, g, b]: [number, number, number, number]): number {
    const channel = (value: number) => {
      const scaled = value / 255;
      return scaled <= 0.03928
        ? scaled / 12.92
        : Math.pow((scaled + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
  }

  function effectiveBackground(
    element: Element,
  ): [number, number, number, number] {
    let node: Element | null = element;
    while (node) {
      const color = parseColor(styleOf(node).backgroundColor);
      if (color[3] > 0) {
        return color;
      }
      node = node.parentElement;
    }
    return [255, 255, 255, 1];
  }

  function contrastOf(element: Element): number {
    const foreground = parseColor(styleOf(element).color);
    const background = effectiveBackground(element);
    const light = Math.max(luminance(foreground), luminance(background));
    const dark = Math.min(luminance(foreground), luminance(background));
    return (light + 0.05) / (dark + 0.05);
  }

  describe("偏好面板视觉方向 A（真实视口）", function () {
    this.timeout(60000);

    let original: ProfilesDocument | null = null;
    let originalLastProfileId = "";
    let fixture: ProfilesDocument | null = null;
    let profileId = "";
    let frames: PaneFrame[] = [];

    const transport: Transport = async (url) => {
      expect(url).to.contain("/models");
      return new Response(
        JSON.stringify({
          data: [
            { id: "probe-remote-alpha", object: "model" },
            {
              id: "probe-remote-beta",
              object: "model",
              display_name: LONG_LIST_NAME,
              context_window: 128000,
              modalities: { input: ["text", "image"] },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const openMounted = async (width: number): Promise<PaneFrame> => {
      const pane = await openPaneFrame(width);
      frames.push(pane);
      mountProfilesEditor(pane.win, { transport });
      await until(
        () =>
          (pane.profileSlot.querySelector(".zah-pref-select")
            ?.childElementCount ?? 0) > 0,
        `${width}px 探针挂载配置下拉`,
      );
      await until(
        () => pane.models.querySelectorAll(".zah-model-added-row").length === 2,
        `${width}px 探针渲染模型行`,
      );
      return pane;
    };

    before(async function () {
      original = await readProfiles();
      originalLastProfileId = readLastProfileId();
      const profile = createProfile({
        name: LONG_PROFILE_NAME,
        baseURL: "http://127.0.0.1:8787/v1",
        keyCipher: (await encryptKey("seam2-layout-key")).keyCipher,
      });
      let document = upsertProfile(emptyProfilesDocument(), profile);
      // 接口模型名足够长 + 带 -probe-long 后缀，副行必然折成两行：这正是真实
      // provider/model 命名（如 agi-tongji-edu/DeepSeek-V4.1-Flash）的形状。
      document = upsertModel(
        document,
        profile.id,
        createModel({
          modelName: "agi-tongji-edu/DeepSeek-V4.1-Flash-probe-long",
          displayName: LONG_ADDED_NAME,
          contextWindow: 512000,
          multimodal: true,
          isDefault: true,
        }),
      );
      document = upsertModel(
        document,
        profile.id,
        createModel({
          modelName: "probe-beta",
          displayName: "布局探针 Beta",
        }),
      );
      fixture = document;
      profileId = profile.id;
      await writeProfiles(fixture!);
      writeLastProfileId(profileId);
    });

    after(async function () {
      if (original) {
        await writeProfiles(original);
        writeLastProfileId(originalLastProfileId);
      }
    });

    afterEach(async function () {
      for (const pane of frames) {
        pane.close();
      }
      frames = [];
      await writeProfiles(fixture!);
      writeLastProfileId(profileId);
    });

    it("760 档：96px 标签列与控件同轴，无横向溢出与控件重叠", async function () {
      const pane = await openMounted(760);
      const root = pane.root;
      expect(
        root.scrollWidth,
        `760 档横向溢出：scrollWidth=${root.scrollWidth} clientWidth=${root.clientWidth}`,
      ).to.be.at.most(root.clientWidth);

      const rootLeft = rectOf(root).left;
      const label = labelTextOf(root, "名称");
      const control = controlOf(root, "名称");
      expect(
        Math.round(rectOf(label).left - rootLeft),
        "标签列没有从容器左边缘起排",
      ).to.equal(0);
      expect(
        Math.round(controlColumnLeft(control) - rootLeft),
        `760 档控件没有落在 ${LABEL_COL}px 标签列之后`,
      ).to.equal(LABEL_COL + LABEL_GAP);
      const labelText = textRectOf(label);
      const controlBox = rectOf(control);
      // 真实偏好窗口里 Zotero 在 Windows 上的规则给控件 4px 块级外边距，文字中心实测
      // 比边框盒中心高 4px；探针按真实窗口的基线判定。
      expect(
        Math.abs(
          (labelText.top + labelText.bottom) / 2 -
            (controlBox.top + controlBox.bottom) / 2,
        ),
        `标签文字与控件没有同轴对齐：label=${(labelText.top + labelText.bottom) / 2} control=${(controlBox.top + controlBox.bottom) / 2}`,
      ).to.be.at.most(4);

      const columns = ["名称", "服务商", "接口地址"].map((name) =>
        Math.round(controlColumnLeft(controlOf(root, name)) - rootLeft),
      );
      expect(columns, "字段控件没有共用同一条控件列").to.deep.equal(
        columns.map(() => LABEL_COL + LABEL_GAP),
      );

      const rows = Array.from<HTMLElement>(
        pane.models.querySelectorAll(".zah-model-added-row"),
      );
      expect(rows, "模型行未渲染").to.have.lengthOf(2);
      for (const row of rows) {
        expect(
          Math.round(
            rectOf(row).height - parseFloat(styleOf(row).borderBottomWidth),
          ),
          `模型行高不是 ${MODEL_ROW_H}px`,
        ).to.equal(MODEL_ROW_H);
      }

      for (const control of visibleControls(root).filter(isBoxedControl)) {
        const small =
          control.classList.contains("zah-model-view") ||
          !!control.closest(".zah-pager");
        const expected = small ? CONTROL_H_SM : CONTROL_H;
        expect(
          Math.round(rectOf(control).height),
          `${describeElement(control)} 高度不是 ${expected}px`,
        ).to.equal(expected);
        expect(
          styleOf(control).borderRadius,
          `${describeElement(control)} 圆角不是 4px`,
        ).to.equal("4px");
      }

      const fontSizes = new Set<number>();
      for (const element of Array.from<HTMLElement>(
        root.querySelectorAll("*"),
      )) {
        if (!isVisible(element) || !(element.textContent ?? "").trim()) {
          continue;
        }
        if (element.querySelector("*")) {
          continue;
        }
        fontSizes.add(Math.round(parseFloat(styleOf(element).fontSize)));
      }
      expect(
        [...fontSizes].filter((size) => !FONT_STEPS.includes(size)),
        "字号越出 12 / 13 / 14 / 15 四档",
      ).to.deep.equal([]);
      expect([...fontSizes]).to.include(12);
      expect([...fontSizes]).to.include(13);

      expect(
        overlappingPairs(visibleControls(root)),
        "760 档存在重叠控件",
      ).to.deep.equal([]);
    });

    it("620 档：标签在控件上方成列，无横向溢出与控件重叠", async function () {
      const pane = await openMounted(620);
      const root = pane.root;
      expect(
        root.scrollWidth,
        `620 档横向溢出：scrollWidth=${root.scrollWidth} clientWidth=${root.clientWidth}`,
      ).to.be.at.most(root.clientWidth);

      const rootLeft = rectOf(root).left;
      for (const name of ["名称", "接口地址"]) {
        const label = labelTextOf(root, name);
        const control = controlOf(root, name);
        expect(
          Math.round(rectOf(label).left - rootLeft),
          `620 档「${name}」标签没有回到左边缘`,
        ).to.equal(0);
        expect(
          Math.round(controlColumnLeft(control) - rootLeft),
          `620 档「${name}」控件没有回到左边缘`,
        ).to.equal(0);
        expect(
          rectOf(label).bottom,
          `620 档「${name}」标签没有排在控件上方`,
        ).to.be.at.most(rectOf(control).top + 1);
      }

      expect(
        overlappingPairs(visibleControls(root)),
        "620 档存在重叠控件",
      ).to.deep.equal([]);
    });

    it("副行元信息不单独落到行首：长接口模型名折行时「· 512K」跟着前一段", async function () {
      for (const width of [760, 480]) {
        const pane = await openMounted(width);
        const sub = pane.models.querySelector<HTMLElement>(
          ".zah-model-added-row .zah-model-sub-text",
        )!;
        expect(sub, `${width} 档缺少模型副行`).to.exist;
        const meta = sub.querySelector<HTMLElement>(".zah-model-sub-meta");
        expect(meta, `${width} 档副行没有把元信息分段`).to.exist;
        expect((meta!.textContent ?? "").trim(), "元信息段内容不对").to.equal(
          "· 512K",
        );
        expect(
          styleOf(meta!).whiteSpace,
          `${width} 档元信息段允许换行，会自己落到行首`,
        ).to.equal("nowrap");
        // 分段后的副行文本必须与未分段的原串等价，不能丢字或重复。
        expect(
          (sub.textContent ?? "").replace(/\s+/g, " ").trim(),
          `${width} 档副行文本与未分段时不等价`,
        ).to.equal("agi-tongji-edu/DeepSeek-V4.1-Flash-probe-long · 512K");
        expect(rectOf(sub).right, `${width} 档副行越出容器`).to.be.at.most(
          rectOf(pane.root).right + 1,
        );
      }
    });

    // 探针已对齐真实偏好窗口的 Zotero 的基础样式表：Zotero 把 button 钉死 28px 高，
    // 折行的副行不再撑高行框，副行第二行会压到下一行。
    it("副行折行后行高跟着长，不压到下一行", async function () {
      for (const width of [620, 480]) {
        const pane = await openMounted(width);
        const rows = Array.from<HTMLElement>(
          pane.models.querySelectorAll(".zah-model-added-row"),
        );
        expect(rows, `${width} 档模型行数不对`).to.have.lengthOf(2);
        for (const row of rows) {
          const main = row.querySelector<HTMLElement>(".zah-model-row-main")!;
          expect(main, `${width} 档缺少模型信息区`).to.exist;
          const rowRect = rectOf(row);
          for (const part of Array.from<HTMLElement>(
            main.querySelectorAll("*"),
          ).filter(
            (node) => (node.textContent ?? "").trim() && !node.children.length,
          )) {
            expect(
              rectOf(part).bottom,
              `${width} 档「${(part.textContent ?? "").trim().slice(0, 16)}」溢出所在行：bottom=${Math.round(rectOf(part).bottom)} rowBottom=${Math.round(rowRect.bottom)}`,
            ).to.be.at.most(rowRect.bottom + 1);
          }
          expect(
            main.scrollHeight,
            `${width} 档信息区内容被裁掉：scrollHeight=${main.scrollHeight} clientHeight=${main.clientHeight}`,
          ).to.be.at.most(main.clientHeight + 1);
        }
        for (let i = 1; i < rows.length; i += 1) {
          expect(
            rectOf(rows[i - 1]).bottom,
            `${width} 档第 ${i} 行与上一行重叠`,
          ).to.be.at.most(rectOf(rows[i]).top + 1);
        }
      }
    });

    it("纯 ID 行不渲染第二行且行高为单行；同名带窗口行的第二行只有窗口", async function () {
      const profile = createProfile({
        name: "双行去重探针",
        baseURL: "http://127.0.0.1:8787/v1",
        keyCipher: (await encryptKey("seam2-layout-key")).keyCipher,
      });
      let custom = upsertProfile(emptyProfilesDocument(), profile);
      const bare = createModel({ modelName: "probe-bare" });
      bare.showReasoning = false;
      custom = upsertModel(custom, profile.id, bare);
      custom = upsertModel(
        custom,
        profile.id,
        createModel({
          modelName: "probe-same-name",
          displayName: "probe-same-name",
          contextWindow: 256000,
        }),
      );
      await writeProfiles(custom);
      writeLastProfileId(profile.id);

      const pane = await openMounted(760);
      expect(
        pane.doc.compatMode,
        `探针文档不是标准模式：compatMode=${pane.doc.compatMode}`,
      ).to.equal("CSS1Compat");
      expect(
        pane.doc.querySelector('link[data-zah-prefs-layout="1"]'),
        "产品样式表未载入探针文档",
      ).to.not.equal(null);
      const rows = Array.from<HTMLElement>(
        pane.models.querySelectorAll(".zah-model-added-row"),
      );
      expect(rows, "模型行未渲染").to.have.lengthOf(2);

      const rowHeight = (row: HTMLElement) =>
        Math.round(
          rectOf(row).height - parseFloat(styleOf(row).borderBottomWidth),
        );
      const bareRow = rows[0];
      expect(
        bareRow.querySelector(".zah-model-line2"),
        "纯 ID 行仍渲染了第二行",
      ).to.equal(null);
      expect(
        bareRow.querySelector(".zah-model-badges"),
        "纯 ID 行仍渲染了徽标",
      ).to.equal(null);
      expect(
        rowHeight(bareRow),
        `纯 ID 行高不是单行的 ${MODEL_ROW_SINGLE_LINE_H}px`,
      ).to.equal(MODEL_ROW_SINGLE_LINE_H);

      const sameRow = rows[1];
      const line2 = sameRow.querySelector<HTMLElement>(".zah-model-line2");
      expect(line2, "同名带窗口行没有第二行").to.not.equal(null);
      expect(
        (line2!.querySelector(".zah-model-sub-text")?.textContent ?? "").trim(),
        "同名行的第二行没有只留窗口",
      ).to.equal("256K");
      expect(
        line2!.textContent,
        "同名行的第二行重复了接口模型名",
      ).to.not.contain("probe-same-name");
      expect(
        rowHeight(sameRow),
        `同名带窗口行高不是两行的 ${MODEL_ROW_H}px`,
      ).to.equal(MODEL_ROW_H);
    });

    it("480 档：模型行操作不换行且模型清单不溢出", async function () {
      const pane = await openMounted(480);
      const root = pane.root;
      expect(
        root.scrollWidth,
        `480 档横向溢出：scrollWidth=${root.scrollWidth} clientWidth=${root.clientWidth}`,
      ).to.be.at.most(root.clientWidth);

      const rows = Array.from<HTMLElement>(
        pane.models.querySelectorAll(".zah-model-added-row"),
      );
      expect(rows, "480 档模型行数不对").to.have.lengthOf(2);
      const longRow = rows[0];
      const main = longRow.querySelector<HTMLElement>(".zah-model-row-main")!;
      const actions = longRow.querySelector<HTMLElement>(
        ".zah-model-added-actions",
      )!;
      expect(
        rectOf(actions).left,
        "480 档长名称行的操作换到了下一行或与信息区重叠",
      ).to.be.at.least(rectOf(main).right - 1);
      expect(rectOf(actions).right, "480 档操作区越出模型行").to.be.at.most(
        rectOf(longRow).right + 1,
      );
      const name = longRow.querySelector<HTMLElement>(".zah-model-name-text")!;
      expect(
        name.scrollWidth,
        `480 档长模型名没有被省略号截断：scrollWidth=${name.scrollWidth} clientWidth=${name.clientWidth}`,
      ).to.be.above(name.clientWidth);
      expect(
        styleOf(name).textOverflow,
        "480 档长模型名没有用省略号截断",
      ).to.equal("ellipsis");
      expect(
        Math.round(rectOf(rows[1]).height),
        "480 档短名称模型行高度不对",
      ).to.equal(MODEL_ROW_H);

      (
        pane.doc.getElementById(MODEL_VIEW_LIST_ID) as HTMLButtonElement
      ).click();
      (
        pane.doc.getElementById(FETCH_MODELS_BUTTON_ID) as HTMLButtonElement
      ).click();
      await until(
        () => pane.models.querySelectorAll(".zah-model-row").length === 2,
        "480 档模型清单渲染",
      );
      expect(
        root.scrollWidth,
        `480 档添加视图横向溢出：scrollWidth=${root.scrollWidth} clientWidth=${root.clientWidth}`,
      ).to.be.at.most(root.clientWidth);
      expect(
        overlappingPairs(visibleControls(root)),
        "480 档存在重叠控件",
      ).to.deep.equal([]);
    });

    it("四列图标操作区逐列纵向对齐：默认行与非默认行同列 left 相等", async function () {
      for (const width of [760, 620, 480]) {
        const pane = await openMounted(width);
        const root = pane.root;
        expect(
          root.scrollWidth,
          `${width} 档横向溢出：scrollWidth=${root.scrollWidth} clientWidth=${root.clientWidth}`,
        ).to.be.at.most(root.clientWidth);
        const rows = Array.from<HTMLElement>(
          pane.models.querySelectorAll(".zah-model-added-row"),
        );
        expect(rows, `${width} 档模型行数不对`).to.have.lengthOf(2);

        const buttonsOf = (row: HTMLElement) =>
          Array.from<HTMLButtonElement>(
            row.querySelectorAll(".zah-model-added-actions button"),
          );
        const first = buttonsOf(rows[0]);
        const second = buttonsOf(rows[1]);
        expect(
          first.map((button) => button.dataset.action),
          `${width} 档默认行的四列顺序不对`,
        ).to.deep.equal(ICON_COLUMNS);
        expect(
          second.map((button) => button.dataset.action),
          `${width} 档非默认行的四列顺序不对`,
        ).to.deep.equal(ICON_COLUMNS);
        for (const [index, column] of first.entries()) {
          expect(
            Math.abs(rectOf(column).left - rectOf(second[index]).left),
            `${width} 档第 ${index + 1} 列（${column.dataset.action}）没有纵向对齐：默认行 left=${rectOf(column).left} 非默认行 left=${rectOf(second[index]).left}`,
          ).to.be.at.most(0.5);
        }

        for (const row of rows) {
          const main = row.querySelector<HTMLElement>(".zah-model-row-main")!;
          const actions = row.querySelector<HTMLElement>(
            ".zah-model-added-actions",
          )!;
          expect(
            rectOf(actions).left,
            `${width} 档操作区换行或与信息区重叠`,
          ).to.be.at.least(rectOf(main).right - 1);
          for (const button of buttonsOf(row)) {
            expect(
              Math.round(rectOf(button).width),
              `${width} 档图标按钮被挤压：width=${rectOf(button).width}`,
            ).to.equal(ICON_BTN);
            expect(
              Math.round(rectOf(button).height),
              `${width} 档图标按钮高度不是 ${ICON_BTN}px`,
            ).to.equal(ICON_BTN);
          }
        }

        const longRow = rows[0];
        const name = longRow.querySelector<HTMLElement>(
          ".zah-model-name-text",
        )!;
        expect(name.textContent, `${width} 档长模型名文本不完整`).to.equal(
          LONG_ADDED_NAME,
        );
        expect(
          name.title,
          `${width} 档省略号截断后没有完整名称的悬停提示`,
        ).to.equal(LONG_ADDED_NAME);
        expect(
          styleOf(name).whiteSpace,
          `${width} 档长模型名允许换行，不会用省略号截断`,
        ).to.equal("nowrap");
        expect(
          styleOf(name).textOverflow,
          `${width} 档长模型名没有用省略号截断`,
        ).to.equal("ellipsis");
        expect(
          name.scrollWidth,
          `${width} 档长模型名没有被截断：scrollWidth=${name.scrollWidth} clientWidth=${name.clientWidth}`,
        ).to.be.above(name.clientWidth);
        expect(rectOf(name).right, `${width} 档长模型名越出容器`).to.be.at.most(
          rectOf(root).right + 1,
        );
      }
    });

    it("长配置名在三档宽度下完整可见", async function () {
      for (const width of [760, 620, 480]) {
        const pane = await openMounted(width);
        const root = pane.root;
        const select =
          pane.profileSlot.querySelector<HTMLSelectElement>(
            ".zah-pref-select",
          )!;
        expect(
          select.options[select.selectedIndex]?.textContent,
          `${width} 档配置下拉里的配置名不完整`,
        ).to.equal(LONG_PROFILE_NAME);
        expect(
          Math.round(rectOf(select).width),
          `${width} 档配置下拉塌缩`,
        ).to.be.above(180);
        expect(
          rectOf(select).right,
          `${width} 档配置下拉越出容器`,
        ).to.be.at.most(rectOf(root).right + 1);
        expect(root.scrollWidth, `${width} 档长配置名下横向溢出`).to.be.at.most(
          root.clientWidth,
        );
      }
    });

    it("错误态：字段就地标红报错且不破坏布局", async function () {
      const pane = await openMounted(760);
      const root = pane.root;
      const baseURLInput = pane.profileSlot.querySelector<HTMLInputElement>(
        'input[placeholder^="https://"]',
      )!;
      baseURLInput.value = "ftp://bad";
      baseURLInput.dispatchEvent(
        new pane.win.Event("input", { bubbles: true }),
      );
      buttonOf(pane.profileSlot, "更换密钥").click();
      buttonOf(pane.profileSlot, "保存").click();
      await until(
        () => baseURLInput.dataset.invalid === "true",
        "地址字段标红",
      );

      const errorOf = (label: string) => {
        const slot = fieldOf(root, label)?.querySelector<HTMLElement>(
          ".zah-pref-error",
        );
        expect(slot, `「${label}」没有就地错误位`).to.exist;
        expect(slot!.hidden, `「${label}」错误未显示`).to.equal(false);
        expect((slot!.textContent ?? "").trim()).to.not.equal("");
        return slot!;
      };
      const addressError = errorOf("接口地址");
      errorOf("密钥");
      expect(
        Math.round(rectOf(addressError).left - controlColumnLeft(baseURLInput)),
        "错误没有落在控件列",
      ).to.equal(0);
      expect(rectOf(addressError).top, "错误没有出现在字段下方").to.be.at.least(
        rectOf(baseURLInput).bottom - 1,
      );
      expect(
        Array.from<HTMLElement>(
          root.querySelectorAll(".zah-pref-error"),
        ).filter(isVisible),
        "错误不是就近出现而是多了一处",
      ).to.have.lengthOf(2);
      expect(
        pane.profileSlot.querySelector<HTMLElement>(".zah-pref-status")
          ?.textContent,
        "错误没有统一出口",
      ).to.equal("请先修正标出的字段");
      expect(
        contrastOf(addressError),
        `错误文本对比度不足：${contrastOf(addressError).toFixed(2)}`,
      ).to.be.at.least(4.5);
      expect(
        root.scrollWidth,
        `错误态横向溢出：scrollWidth=${root.scrollWidth} clientWidth=${root.clientWidth}`,
      ).to.be.at.most(root.clientWidth);
      expect(
        overlappingPairs(visibleControls(root)),
        "错误态存在重叠控件",
      ).to.deep.equal([]);
      expect(
        (await readProfiles()).profiles[0]?.baseURL,
        "无效保存仍然落盘",
      ).to.equal("http://127.0.0.1:8787/v1");
    });

    it("密钥行：更换密钥前后标签不跳位，输入框与显示 / 取消同行", async function () {
      const pane = await openMounted(760);
      const field = () => fieldOf(pane.root, "密钥") as HTMLElement;
      const labelText = () => labelTextOf(pane.root, "密钥");

      const maskHeight = Math.round(rectOf(field()).height);

      const maskLabelTop = Math.round(rectOf(labelText()).top);

      buttonOf(pane.profileSlot, "更换密钥").click();
      const keyInput = pane.profileSlot.querySelector<HTMLInputElement>(
        "input[type=password]",
      )!;
      expect(keyInput.hidden, "更换密钥后输入框仍隐藏").to.equal(false);

      // 掩码行与编辑行必须占同一个控件格：否则标签留在原行、输入行落到下一行，
      // 标签上方就空出一块。字段高度必须与掩码态持平（只多出错误 / 状态行的高度）。
      expect(
        Math.round(rectOf(labelText()).top),
        "更换密钥后标签跳位（掩码行与编辑行没共用一个控件格）",
      ).to.equal(maskLabelTop);
      // 掩码行与编辑行必须是同一个控件格的成员：作为 label 的两个兄弟节点时，
      // 网格把第二行落到控件格下方，字段高出一行且标签不再与控件同轴。
      const keySlot =
        pane.profileSlot.querySelector<HTMLElement>(".zah-key-slot");
      expect(keySlot, "密钥掩码行与编辑行没有共用控件格").to.exist;
      expect(
        keySlot!.contains(keyInput),
        "密钥输入框不在共用控件格里",
      ).to.equal(true);
      // 真实偏好窗口里 Zotero 在 Windows 上的规则给 input 与 button 相同的 4px 块级外边距，
      // 掩码态与编辑态共用控件格时字段天然等高，不需要再扣输入框外边距。
      const keyInputMargin = Math.round(
        parseFloat(styleOf(keyInput).marginTop) +
          parseFloat(styleOf(keyInput).marginBottom),
      );
      expect(
        Math.round(rectOf(field()).height),
        `更换密钥后字段多出留白：掩码态=${maskHeight}px 编辑态=${Math.round(rectOf(field()).height)}px 输入框外边距=${keyInputMargin}px`,
      ).to.equal(maskHeight);
      const toggle = buttonOf(pane.profileSlot, "显示");
      expect(
        Math.round(rectOf(toggle).top - rectOf(keyInput).top),
        "「显示」按钮没有与密钥输入框同行",
      ).to.equal(0);
      expect(
        Math.round(rectOf(toggle).bottom - rectOf(keyInput).bottom),
        "「显示」按钮与密钥输入框高度不一致",
      ).to.equal(0);
      expect(
        rectOf(toggle).left,
        "「显示」按钮没有落在输入框右侧",
      ).to.be.at.least(rectOf(keyInput).right - 1);
    });

    it("详情态：配置只读摘要、生成参数与保存模型栏，无拉取/新增/删除入口", async function () {
      const pane = await openMounted(760);
      const root = pane.root;
      const longRow = pane.models.querySelector<HTMLElement>(
        ".zah-model-added-row",
      )!;
      longRow.querySelector<HTMLButtonElement>('[data-action="edit"]')!.click();
      await until(
        () =>
          root.querySelector<HTMLElement>(".zah-profile-summary")?.hidden ===
          false,
        "进入模型详情",
      );

      const summary = root.querySelector<HTMLElement>(".zah-profile-summary")!;
      expect(summary.textContent, "只读摘要没有显示完整配置名").to.contain(
        LONG_PROFILE_NAME,
      );
      const nameValue = summary.querySelector<HTMLElement>(
        ".zah-profile-summary-value",
      )!;
      expect(nameValue.scrollWidth, "只读摘要里的配置名被裁掉").to.be.at.most(
        nameValue.clientWidth + 1,
      );
      expect(
        isVisible(
          pane.profileSlot.querySelector<HTMLInputElement>(
            'input[placeholder^="例如"]',
          )!,
        ),
        "详情态配置表单没有切只读",
      ).to.equal(false);

      expect(
        root.querySelectorAll(".zah-param-toggle"),
        "详情态缺少三项生成参数",
      ).to.have.lengthOf(3);
      const saveBars = Array.from<HTMLElement>(
        root.querySelectorAll(".zah-save-bar"),
      ).filter(isVisible);
      expect(saveBars, "详情态应只有一条保存模型栏").to.have.lengthOf(1);
      expect(saveBars[0].textContent).to.contain("保存模型");

      for (const label of [
        "新建供应商配置",
        "删除这个配置…",
        "拉取",
        "重新拉取",
        "模型清单",
        "已添加 (2)",
      ]) {
        const visible = Array.from<HTMLButtonElement>(
          root.querySelectorAll("button"),
        ).filter(
          (button) =>
            (button.textContent ?? "").trim() === label && isVisible(button),
        );
        expect(visible, `详情态仍渲染「${label}」`).to.have.lengthOf(0);
      }
      expect(
        Array.from<HTMLButtonElement>(
          root.querySelectorAll(".zah-model-added-actions button"),
        ).filter(isVisible),
        "详情态仍渲染模型行操作按钮",
      ).to.have.lengthOf(0);

      const detail = root.querySelector<HTMLElement>(".zah-model-detail")!;
      const detailField = detail.querySelector<HTMLElement>(".zah-pref-field")!;
      expect(styleOf(detail).paddingLeft, "详情态没有 16px 缩进").to.equal(
        "16px",
      );
      expect(
        Math.round(rectOf(detailField).left - rectOf(detail).left),
        "详情态缩进没有作用到字段",
      ).to.equal(17);
      expect(
        root.scrollWidth,
        `详情态横向溢出：scrollWidth=${root.scrollWidth} clientWidth=${root.clientWidth}`,
      ).to.be.at.most(root.clientWidth);
      expect(
        overlappingPairs(visibleControls(root)),
        "详情态存在重叠控件",
      ).to.deep.equal([]);
    });

    it("空配置态：普通新建表单无横向溢出", async function () {
      await writeProfiles(emptyProfilesDocument());
      writeLastProfileId("");
      for (const width of [760, 480]) {
        const pane = await openPaneFrame(width);
        frames.push(pane);
        mountProfilesEditor(pane.win, { transport });
        await until(
          () =>
            (pane.profileSlot.querySelector<HTMLSelectElement>(
              ".zah-pref-select",
            )?.options.length ?? 0) > 0,
          `${width} 档空态下拉填充`,
        );
        const root = pane.root;
        expect(
          buttonOf(root, "创建供应商配置").hidden,
          "空态没有显示新建保存栏",
        ).to.equal(false);
        expect(
          pane.models.querySelectorAll(".zah-model-added-row").length,
          "空态渲染了模型行",
        ).to.equal(0);
        expect(
          pane.models.textContent,
          "空态缺少保存后自动拉取模型说明",
        ).to.contain("保存后自动拉取模型");
        expect(
          root.scrollWidth,
          `${width} 档空态横向溢出：scrollWidth=${root.scrollWidth} clientWidth=${root.clientWidth}`,
        ).to.be.at.most(root.clientWidth);
        expect(
          overlappingPairs(visibleControls(root)),
          `${width} 档空态存在重叠控件`,
        ).to.deep.equal([]);
      }
    });

    it("键盘可达：无正 tabindex、焦点环规则命中且不被裁剪", async function () {
      for (const width of [760, 620, 480]) {
        const pane = await openMounted(width);
        const root = pane.root;
        const focusables = visibleControls(root).filter(
          (element) => !(element as HTMLButtonElement).disabled,
        );
        expect(focusables.length, `${width} 档可聚焦控件太少`).to.be.above(10);

        const positive = Array.from<HTMLElement>(
          root.querySelectorAll("[tabindex]"),
        ).filter((element) => Number(element.getAttribute("tabindex")) > 0);
        expect(positive, "存在正 tabindex，tab 顺序被打乱").to.deep.equal([]);

        const clipped: string[] = [];
        // :focus 只在获得焦点的文档里匹配，先把探针视口设成焦点目标。
        pane.win.focus();
        // 与产品自身的 reduced-motion 分支一致：关掉过渡，读到焦点环的最终值。
        const noMotion = pane.doc.createElementNS(XHTML_NS, "style");
        noMotion.textContent = ":root { --zah-pref-dur: 0ms; }";
        pane.doc.documentElement!.append(noMotion);
        for (const element of focusables) {
          element.focus();
          expect(
            pane.doc.activeElement,
            `${describeElement(element)} 无法通过键盘聚焦`,
          ).to.equal(element);
          expect(
            focusRuleCovers(pane, element),
            `${describeElement(element)} 没有焦点态规则`,
          ).to.equal(true);
          if (
            element.matches(
              ".zah-pref-input, .zah-pref-select, .zah-model-search",
            )
          ) {
            expect(
              styleOf(element).boxShadow,
              `${describeElement(element)} 聚焦后没有可见焦点环`,
            ).to.contain("3px");
          }
          const box = rectOf(element);
          let node = element.parentElement;
          while (node && node !== root) {
            const overflow = styleOf(node).overflow;
            if (overflow === "hidden" || overflow === "clip") {
              const outer = rectOf(node);
              if (
                outer.left > box.left - 3 ||
                outer.top > box.top - 3 ||
                outer.right < box.right + 3 ||
                outer.bottom < box.bottom + 3
              ) {
                clipped.push(
                  `${describeElement(element)} 的焦点环被 ${node.className || node.tagName} 裁剪`,
                );
              }
            }
            node = node.parentElement;
          }
        }
        expect(clipped, `${width} 档焦点环被裁剪`).to.deep.equal([]);

        const order = focusables.map((element) => {
          const box = rectOf(element);
          return {
            top: Math.round(box.top),
            bottom: Math.round(box.bottom),
            left: Math.round(box.left),
            label: describeElement(element),
          };
        });
        for (let index = 1; index < order.length; index += 1) {
          const previous = order[index - 1];
          const current = order[index];
          // 同一行内按左右，换行后按上下：DOM 序就是自然阅读序。
          const sameRow =
            current.top < previous.bottom - 1 &&
            current.bottom > previous.top + 1;
          const inOrder = sameRow
            ? current.left >= previous.left - 2
            : current.top > previous.top - 2;
          expect(
            inOrder,
            `tab 顺序与视觉顺序不一致：${previous.label} → ${current.label}`,
          ).to.equal(true);
        }
      }
    });

    it("文本对比度达 WCAG AA", async function () {
      const pane = await openMounted(760);
      const root = pane.root;
      const selectors = [
        ".zah-pref-label > span",
        ".zah-pref-hint",
        ".zah-model-name-text",
        ".zah-model-sub-text",
        ".zah-badge",
        ".zah-pref-heading",
        ".zah-model-note",
        ".zah-model-count",
        ".zah-key-mask",
        ".zah-pref-button",
      ];
      const samples: { label: string; ratio: number }[] = [];
      for (const selector of selectors) {
        for (const element of Array.from<HTMLElement>(
          root.querySelectorAll(selector),
        )) {
          if (!isVisible(element) || !(element.textContent ?? "").trim()) {
            continue;
          }
          const background = effectiveBackground(element);
          samples.push({
            label: `${selector}「${(element.textContent ?? "").trim().slice(0, 6)}」on rgb(${background.slice(0, 3).join(",")})`,
            ratio: contrastOf(element),
          });
        }
      }
      expect(samples.length, "对比度采样点太少").to.be.above(8);
      expect(
        samples
          .filter((sample) => sample.ratio < 4.5)
          .map((sample) => `${sample.label}=${sample.ratio.toFixed(2)}`),
        "对比度低于 WCAG AA 4.5:1",
      ).to.deep.equal([]);
    });
  });
});
