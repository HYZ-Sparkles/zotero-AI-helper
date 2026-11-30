// Seam 2a：真实主窗口里量偏好面板 select 宽度与模型清单首屏，样式取自产品 preferences.css。
import {
  DIAGNOSTICS_STATUS_ID,
  FETCH_MODELS_BUTTON_ID,
  mountDiagnostics,
  TEST_CONNECTION_BUTTON_ID,
} from "../../src/modules/prefs/diagnostics";
import { MODEL_PAGE_SIZE } from "../../src/modules/prefs/modelList";
import {
  createProfile,
  emptyProfilesDocument,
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
    doc.documentElement.append(link);
  });
  expect(link.sheet, "产品 CSS 未在主窗口生效").to.exist;
  await Zotero.Promise.delay(100);
  return link;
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
  const connection = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
  connection.id = "zah-connection-slot";
  const models = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
  models.id = "zah-models-slot";
  const advanced = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
  advanced.id = "zah-advanced-slot";

  const labels = ["当前配置", "接口地址", "当前默认模型"];
  for (const text of labels) {
    const field = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    field.className = "zah-connection-field";
    const label = doc.createElementNS(XHTML_NS, "label") as HTMLLabelElement;
    label.className = "zah-pref-label zah-select-label";
    const span = doc.createElementNS(XHTML_NS, "span") as HTMLElement;
    span.textContent = text;
    const select = doc.createElementNS(XHTML_NS, "select") as HTMLSelectElement;
    select.className = "zah-pref-select";
    label.append(span, select);
    field.append(label);
    connection.append(field);
  }

  groupbox.append(connection, models, advanced);
  host.append(groupbox);
  doc.documentElement.append(host);
  return {
    host,
    selects: Array.from(
      host.querySelectorAll<HTMLSelectElement>(".zah-pref-select"),
    ),
  };
}

async function until(check: () => boolean, message: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`等待超时：${message}`);
    }
    await Zotero.Promise.delay(20);
  }
}

describe("偏好面板布局（Seam 2a）", function () {
  this.timeout(30000);

  let win: any;
  let styleLink: HTMLLinkElement | null = null;
  let host: HTMLElement | null = null;
  let original: ProfilesDocument | null = null;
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
    await writeProfiles(upsertProfile(emptyProfilesDocument(), profile));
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
    const actions = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    actions.className = "zah-pref-actions";
    const fetchButton = doc.createElementNS(
      XHTML_NS,
      "button",
    ) as HTMLButtonElement;
    fetchButton.id = FETCH_MODELS_BUTTON_ID;
    fetchButton.type = "button";
    fetchButton.textContent = "重新拉取";
    const testButton = doc.createElementNS(
      XHTML_NS,
      "button",
    ) as HTMLButtonElement;
    testButton.id = TEST_CONNECTION_BUTTON_ID;
    testButton.type = "button";
    testButton.textContent = "测试连接";
    actions.append(fetchButton, testButton);
    const status = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    status.id = DIAGNOSTICS_STATUS_ID;
    status.className = "zah-pref-status";
    root.append(models, actions, status);
    doc.documentElement.append(root);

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
    mountDiagnostics(win as Window, {
      profileId: () => profileId,
      transport,
    });

    const rows = () =>
      Array.from(root.querySelectorAll<HTMLElement>(".zah-model-row"));
    fetchButton.click();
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
});
