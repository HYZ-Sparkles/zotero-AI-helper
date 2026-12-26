// e2e S2-7.1 / S2-7.2：偏好面板连接配置、模型清单搜索/分页与生成参数的真机交互。
// 用主窗口 probe DOM 挂载产品 mountProfilesEditor（内含模型工作区），不打开真实偏好面板窗口。
import {
  ADD_MODELS_ID,
  MODEL_TEST_STATUS_ID,
  FETCH_MODELS_BUTTON_ID,
  MODEL_VIEW_ADDED_ID,
  MODEL_VIEW_LIST_ID,
} from "../../src/modules/prefs/modelWorkspace";
import { MODEL_PAGE_SIZE } from "../../src/modules/prefs/modelList";
import { mountProfilesEditor } from "../../src/modules/prefs/profilesEditor";
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
  modelsOf,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import { encryptKey } from "../../src/modules/profiles/secrets";
import {
  profilesPath,
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import {
  readJSONFile,
  writeJSONFileAtomic,
} from "../../src/modules/storage/file";
import type { Transport } from "../../src/modules/pipeline/transport";
import { until } from "./harness";
import { exactButton, rowAction } from "./modelWorkspaceProbe";

const TEST_KEY = "sk-seam2-seam2-test-key";
const BASE_URL = "http://127.0.0.1:8787/v1";
const XHTML_NS = "http://www.w3.org/1999/xhtml";

let win: any;

function modelsPayload(count: number) {
  return {
    object: "list",
    data: Array.from({ length: count }, (_, index) => ({
      id: `flow-model-${index + 1}`,
      object: "model",
    })),
  };
}

const SEARCH_PAYLOAD = {
  object: "list",
  data: [
    { id: "alpha-echo", object: "model" },
    { id: "alpha-bold", object: "model" },
    { id: "beta-calm", object: "model" },
    { id: "gamma-dawn", object: "model" },
  ],
};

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
  link.setAttribute("data-zah-prefs-flow", "1");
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

interface Probe {
  host: HTMLElement;
  profileSlot: HTMLElement;
  models: HTMLElement;
  status: HTMLElement;
  rows(): HTMLElement[];
  boxes(): HTMLInputElement[];
  click(id: string): void;
  showAddView(): void;
  showAddedView(): void;
  fetchButton(): HTMLButtonElement | null;
  fetchStatus(): HTMLElement | null;
  dirtyHint(): HTMLElement | null;
  remove(): void;
}

function controls<T extends HTMLElement>(
  root: HTMLElement,
  selector: string,
): T[] {
  return Array.from(root.querySelectorAll<T>(selector));
}

function selectOptions(select: HTMLSelectElement): HTMLOptionElement[] {
  return Array.from(select.options) as HTMLOptionElement[];
}

function withText<T extends HTMLElement>(
  elements: T[],
  text: string,
): T | undefined {
  return elements.find((element) => {
    const label = element.closest("label");
    return [
      element.textContent,
      element.getAttribute("placeholder"),
      element.getAttribute("aria-label"),
      label?.textContent,
    ].some((value) => (value ?? "").includes(text));
  });
}

function setValue(
  element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  value: string,
): void {
  element.value = value;
  element.dispatchEvent(new win.Event("input", { bubbles: true }));
  element.dispatchEvent(new win.Event("change", { bubbles: true }));
}

function pagerButton(
  pager: HTMLElement,
  direction: "prev" | "next",
): HTMLButtonElement {
  const buttons = controls<HTMLButtonElement>(pager, "button");
  const found =
    (direction === "next"
      ? (withText(buttons, "下一页") ??
        withText(buttons, "下页") ??
        withText(buttons, "›") ??
        withText(buttons, ">"))
      : (withText(buttons, "上一页") ??
        withText(buttons, "上页") ??
        withText(buttons, "‹") ??
        withText(buttons, "<"))) ??
    buttons[direction === "next" ? buttons.length - 1 : 0];
  expect(found, `分页控件缺少${direction === "next" ? "下一页" : "上一页"}按钮`)
    .to.exist;
  return found;
}

describe("S2-7.1 / 7.2 偏好面板供应商配置流程", function () {
  this.timeout(30000);

  let styleLink: HTMLLinkElement | null = null;
  let probe: Probe | null = null;
  let original: ProfilesDocument;
  let originalLastProfileId = "";
  let hadAddonGlobal = false;
  let payload: unknown = null;
  let requests: Array<{
    url: string;
    body: any;
    authorization: string | undefined;
  }> = [];
  let fixture: ProfilesDocument;
  let fixtureProfileId = "";
  /** 下一条 /models 请求挂起，直到测试显式放行。 */
  let holdNextModels = false;
  let heldModels: Array<() => void> = [];
  /** /models 一律失败，用于就近错误用例。 */
  let failModels = false;

  /** 请求头名大小写不敏感：按小写比对，断言不依赖写法。 */
  const headerValue = (
    headers: Record<string, string> | undefined,
    name: string,
  ): string | undefined =>
    Object.entries(headers ?? {}).find(
      ([key]) => key.toLowerCase() === name,
    )?.[1];

  const responder: Transport = async (url, init) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    requests.push({
      url,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      authorization: headerValue(headers, "authorization"),
    });
    // 挂起期间 payload 可能被改，响应体按请求发出时的值算。
    const responsePayload = payload;
    if (url.endsWith("/models")) {
      if (failModels) {
        return new Response(JSON.stringify({ error: { message: "boom" } }), {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      }
      if (holdNextModels) {
        holdNextModels = false;
        await new Promise<void>((resolve) => heldModels.push(resolve));
      }
      return new Response(JSON.stringify(responsePayload), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.endsWith("/chat/completions")) {
      return new Response(
        JSON.stringify({
          id: "chatcmpl-flow",
          object: "chat.completion",
          model: "flow-model-1",
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: "OK" },
              finish_reason: "stop",
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  };

  const mountProbe = (): Probe => {
    const doc: Document = win.document;
    const host = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    host.id = "zah-prefs-flow-probe";
    host.style.cssText =
      "position:fixed;top:0;left:-2000px;width:620px;height:800px;";

    const profileSlot = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    profileSlot.id = "zah-profile-slot";
    const models = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    models.id = "zah-models-slot";

    const status = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    status.id = MODEL_TEST_STATUS_ID;
    status.className = "zah-pref-status";
    status.setAttribute("role", "status");

    const clearSlot = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    clearSlot.id = "zah-clear-conversations";
    const clearStatus = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    clearStatus.id = "zah-clear-status";

    host.append(profileSlot, models, status, clearSlot, clearStatus);
    doc.documentElement!.append(host);

    expect(styleLink, "产品 preferences.css 未加载").to.exist;
    mountProfilesEditor(win as Window, { transport: responder });

    return {
      host,
      profileSlot,
      models,
      status,
      rows: () => controls<HTMLElement>(models, ".zah-model-row"),
      boxes: () => controls<HTMLInputElement>(models, "input[type=checkbox]"),
      click: (id: string) => {
        const button = doc.getElementById(id) as HTMLButtonElement;
        expect(button, `probe 缺少按钮 ${id}`).to.exist;
        button.click();
      },
      showAddView: () => {
        const button = doc.getElementById(
          MODEL_VIEW_LIST_ID,
        ) as HTMLButtonElement | null;
        expect(button, "模型区缺少添加模型视图").to.exist;
        button!.click();
      },
      showAddedView: () => {
        const button = doc.getElementById(
          MODEL_VIEW_ADDED_ID,
        ) as HTMLButtonElement | null;
        expect(button, "模型区缺少已添加视图").to.exist;
        button!.click();
      },
      fetchButton: () =>
        doc.getElementById(FETCH_MODELS_BUTTON_ID) as HTMLButtonElement | null,
      fetchStatus: () =>
        models.querySelector<HTMLElement>(".zah-model-fetch-status"),
      dirtyHint: () =>
        models.querySelector<HTMLElement>(".zah-model-dirty-hint"),
      remove: () => {
        host.remove();
      },
    };
  };

  before(async function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    const instance = (Zotero as any).ZoteroAIHelper;
    expect(instance, "插件实例未挂到 Zotero 全局").to.exist;
    hadAddonGlobal = Object.prototype.hasOwnProperty.call(globalThis, "addon");
    if (!hadAddonGlobal) {
      Object.defineProperty(globalThis, "addon", {
        value: instance,
        configurable: true,
        writable: true,
      });
    }
    styleLink = await loadPrefsCss(win.document);
    original = await readProfiles();
    originalLastProfileId = readLastProfileId();

    const profile = createProfile({
      name: "偏好面板流程探针",
      baseURL: BASE_URL,
      keyCipher: (await encryptKey(TEST_KEY)).keyCipher,
    });
    const model = createModel({
      modelName: "flow-seed",
      displayName: "Flow Seed",
    });
    model.generationParams = { temperature: 0.2, top_p: 1, max_tokens: 4096 };
    let document = upsertProfile(emptyProfilesDocument(), profile);
    document = upsertModel(document, profile.id, model);
    document = setDefaultModel(document, profile.id, model.id);
    fixture = document;
    fixtureProfileId = profile.id;
  });

  after(async function () {
    probe?.remove();
    probe = null;
    styleLink?.remove();
    styleLink = null;
    await writeProfiles(original);
    writeLastProfileId(originalLastProfileId);
    if (!hadAddonGlobal) {
      Reflect.deleteProperty(globalThis, "addon");
    }
  });

  beforeEach(async function () {
    requests = [];
    payload = modelsPayload(3);
    holdNextModels = false;
    heldModels = [];
    failModels = false;
    await writeProfiles(fixture);
    writeLastProfileId(fixtureProfileId);
    probe = mountProbe();
    await until(
      () =>
        controls<HTMLSelectElement>(probe!.profileSlot, "select").some(
          (select) =>
            Array.from(select.options).some((option) =>
              (option.textContent ?? "").includes("偏好面板流程探针"),
            ),
        ),
      "配置表单异步填充",
    );
  });

  afterEach(function () {
    probe?.remove();
    probe = null;
  });

  it("服务商下拉与真实地址常驻可见；选服务商填地址，手改地址自动切自定义", function () {
    const providerSelect = controls<HTMLSelectElement>(
      probe!.profileSlot,
      "select",
    ).find((select) =>
      selectOptions(select).some((option) => /^https?:\/\//.test(option.value)),
    );
    expect(providerSelect, "供应商配置区缺少服务商下拉").to.exist;
    const urlOptions = selectOptions(providerSelect!).filter((option) =>
      /^https?:\/\//.test(option.value),
    );
    expect(urlOptions, "服务商缺少带接口地址的选项").to.have.length.greaterThan(
      1,
    );
    const customOption = selectOptions(providerSelect!).find((option) =>
      (option.textContent ?? "").includes("自定义"),
    );
    expect(customOption, "服务商缺少自定义选项").to.exist;
    expect(providerSelect!.hidden, "服务商下拉应常驻可见").to.equal(false);

    const addressInput = () =>
      controls<HTMLInputElement>(probe!.profileSlot, "input").find((input) =>
        (input.placeholder ?? "").includes("https://"),
      );
    const hint = () =>
      controls<HTMLElement>(probe!.profileSlot, ".zah-pref-hint").find((node) =>
        (node.textContent ?? "").includes("GET "),
      );
    expect(addressInput(), "供应商配置区缺少真实地址输入框").to.exist;
    expect(addressInput()!.hidden, "真实地址应常驻可见").to.equal(false);
    expect(addressInput()!.disabled).to.equal(false);
    expect(
      providerSelect!.value,
      "当前地址非内置供应商时应显示自定义",
    ).to.equal(customOption!.value);

    setValue(providerSelect!, urlOptions[0].value);
    expect(
      hint()?.textContent,
      "选中第一个服务商后未生成接口地址提示",
    ).to.contain(`GET ${urlOptions[0].value}/models`);
    expect(addressInput()!.value, "选中服务商后地址未填入").to.equal(
      urlOptions[0].value,
    );

    setValue(providerSelect!, urlOptions[1].value);
    expect(
      hint()?.textContent,
      "切换到第二个服务商后地址提示未跟随变化",
    ).to.contain(`GET ${urlOptions[1].value}/models`);
    expect(addressInput()!.value, "切换到第二个服务商后地址未填入").to.equal(
      urlOptions[1].value,
    );

    setValue(addressInput()!, "https://manual.example.com/v1");
    expect(
      providerSelect!.value,
      "手改地址后服务商没有自动切为自定义",
    ).to.equal(customOption!.value);
    expect(addressInput()!.value).to.equal("https://manual.example.com/v1");
    expect(hint()?.textContent, "手改地址后提示未跟随").to.contain(
      "GET https://manual.example.com/v1/models",
    );
  });

  it("已手改的名称不被内置供应商覆盖；取消后名称、地址与服务商回到已保存值", function () {
    const nameInput = () =>
      controls<HTMLInputElement>(probe!.profileSlot, "input").find((input) =>
        (input.placeholder ?? "").includes("Magpie"),
      );
    const providerSelect = controls<HTMLSelectElement>(
      probe!.profileSlot,
      "select",
    ).find((select) =>
      selectOptions(select).some((option) => /^https?:\/\//.test(option.value)),
    )!;
    const urlOptions = selectOptions(providerSelect).filter((option) =>
      /^https?:\/\//.test(option.value),
    );
    const savedName = nameInput()!.value;
    const customOption = selectOptions(providerSelect).find((option) =>
      (option.textContent ?? "").includes("自定义"),
    )!;
    const addressInput = controls<HTMLInputElement>(
      probe!.profileSlot,
      "input",
    ).find((input) => (input.placeholder ?? "").includes("https://"))!;
    const saveBar =
      probe!.profileSlot.querySelector<HTMLElement>(".zah-save-bar");
    expect(saveBar, "供应商配置区缺少保存栏").to.exist;
    expect(saveBar!.hidden, "未改动前保存栏应隐藏").to.equal(true);

    setValue(nameInput()!, "手写的名称");
    setValue(providerSelect, urlOptions[0].value);
    expect(nameInput()!.value, "已手改的名称被内置供应商覆盖").to.equal(
      "手写的名称",
    );
    expect(saveBar!.hidden, "改动后保存栏应出现").to.equal(false);

    exactButton(probe!.profileSlot, "取消").click();
    expect(nameInput()!.value, "取消后名称没有回到已保存值").to.equal(
      savedName,
    );
    expect(addressInput.value).to.equal(BASE_URL);
    expect(providerSelect.value, "取消后服务商没有回到已保存值").to.equal(
      customOption.value,
    );
    expect(saveBar!.hidden, "取消后保存栏应隐藏").to.equal(true);
  });

  it("更换密钥后保存自动拉取模型并渲染全部模型行；拉取只发一次", async function () {
    payload = modelsPayload(3);
    const keyInput = controls<HTMLInputElement>(
      probe!.profileSlot,
      "input[type=password]",
    )[0];
    expect(keyInput, "供应商配置区缺少密钥输入框").to.exist;
    expect(keyInput.hidden, "已有密钥时输入框应隐藏").to.equal(true);
    expect(
      controls<HTMLElement>(probe!.profileSlot, ".zah-key-mask")[0]?.hidden,
      "已有密钥时掩码应可见",
    ).to.equal(false);
    exactButton(probe!.profileSlot, "更换密钥").click();
    expect(keyInput.hidden, "点更换密钥后输入框应出现").to.equal(false);
    expect(keyInput.value, "更换时输入框应为空").to.equal("");
    setValue(keyInput, TEST_KEY);

    const save = exactButton(probe!.host, "保存");
    expect(save, "供应商配置区缺少保存按钮").to.exist;
    expect(save!.disabled, "填写密钥后保存按钮仍不可用").to.equal(false);
    save!.click();

    await until(
      () => requests.some((request) => request.url.endsWith("/models")),
      "保存后自动拉取模型请求",
    );
    // 模型清单只在「添加模型」视图里渲染。
    probe!.showAddView();
    await until(() => probe!.rows().length === 3, "保存后模型清单渲染 3 行");
    await until(
      () => exactButton(probe!.host, "保存").disabled,
      "保存完成后保存栏收起",
    );
    expect(probe!.rows(), "模型行数与 payload 不一致").to.have.lengthOf(3);
    expect(probe!.status.textContent).to.contain("拉取到 3 个模型");
    expect(
      requests.filter((request) => request.url.endsWith("/models")),
      "保存后自动拉取应只发一次",
    ).to.have.lengthOf(1);
    expect(
      controls<HTMLElement>(probe!.profileSlot, ".zah-key-mask")[0]?.hidden,
      "保存后已有密钥仍应只显示掩码",
    ).to.equal(false);
    expect(
      probe!.profileSlot.textContent ?? "",
      "界面不应出现明文密钥",
    ).to.not.contain(TEST_KEY);
  });

  it("搜索过滤模型清单且跨搜索保持勾选状态", async function () {
    payload = SEARCH_PAYLOAD;
    probe!.showAddView();
    probe!.click(FETCH_MODELS_BUTTON_ID);
    await until(() => probe!.rows().length === 4, "搜索前渲染 4 行");
    await until(
      () =>
        win.document.getElementById(FETCH_MODELS_BUTTON_ID)?.textContent ===
        "重新拉取",
      "模型拉取结束",
    );

    const search =
      withText(controls<HTMLInputElement>(probe!.models, "input"), "搜索") ??
      controls<HTMLInputElement>(probe!.models, "input").find(
        (input) => input.type === "search",
      );
    expect(search, "模型区缺少搜索输入框").to.exist;

    setValue(search!, "alpha");
    await until(() => probe!.rows().length === 2, "搜索 alpha 后过滤为 2 行");
    expect(probe!.rows(), "搜索结果行数不为 2").to.have.lengthOf(2);

    const alphaBox = probe!.boxes().find((box) => box.value === "alpha-echo");
    expect(alphaBox, "搜索结果缺少 alpha-echo 勾选项").to.exist;
    alphaBox!.checked = true;
    alphaBox!.dispatchEvent(new win.Event("change", { bubbles: true }));

    setValue(search!, "");
    await until(() => probe!.rows().length === 4, "清空搜索后恢复 4 行");
    const kept = probe!.boxes().find((box) => box.value === "alpha-echo");
    expect(kept?.checked, "跨搜索后 alpha-echo 勾选状态丢失").to.equal(true);
  });

  it("模型清单首屏 20 行、可翻页且跨页保持勾选状态", async function () {
    payload = modelsPayload(23);
    probe!.showAddView();
    probe!.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.rows().length === MODEL_PAGE_SIZE,
      `首屏渲染 ${MODEL_PAGE_SIZE} 行`,
    );
    await until(
      () =>
        win.document.getElementById(FETCH_MODELS_BUTTON_ID)?.textContent ===
        "重新拉取",
      "模型拉取结束",
    );
    expect(MODEL_PAGE_SIZE).to.equal(20);
    expect(probe!.rows(), "首屏行数不等于分页大小").to.have.lengthOf(20);
    expect(
      probe!.models.querySelector(".zah-model-count")?.textContent,
    ).to.contain("共 23 个");
    const pager = probe!.models.querySelector<HTMLElement>(".zah-pager");
    expect(pager, "模型清单缺少分页控件").to.exist;
    expect(pager!.querySelector("span")?.textContent).to.equal("1 / 2");

    const firstBox = probe!.boxes().find((box) => box.value === "flow-model-1");
    expect(firstBox, "首页缺少 flow-model-1 勾选项").to.exist;
    firstBox!.checked = true;
    firstBox!.dispatchEvent(new win.Event("change", { bubbles: true }));

    pagerButton(pager!, "next").click();
    await until(() => probe!.rows().length === 3, "第二页渲染 3 行");
    expect(pager!.querySelector("span")?.textContent).to.equal("2 / 2");

    const secondBox = probe!
      .boxes()
      .find((box) => box.value === "flow-model-21");
    expect(secondBox, "第二页缺少 flow-model-21 勾选项").to.exist;
    secondBox!.checked = true;
    secondBox!.dispatchEvent(new win.Event("change", { bubbles: true }));

    pagerButton(pager!, "prev").click();
    await until(
      () => probe!.boxes().some((box) => box.value === "flow-model-1"),
      "返回首页",
    );
    expect(
      probe!.boxes().find((box) => box.value === "flow-model-1")?.checked,
      "跨页返回后首页勾选状态丢失",
    ).to.equal(true);

    pagerButton(pager!, "next").click();
    await until(
      () => probe!.boxes().some((box) => box.value === "flow-model-21"),
      "再次进入第二页",
    );
    expect(
      probe!.boxes().find((box) => box.value === "flow-model-21")?.checked,
      "跨页往返后第二页勾选状态丢失",
    ).to.equal(true);
  });

  it("模型详情与配置编辑器互斥：详情打开时配置表单只读，配置有未保存修改时进详情先走三选一", async function () {
    const row = () =>
      controls<HTMLElement>(probe!.models, ".zah-model-added-row")[0];
    expect(row(), "已添加视图缺少模型行").to.exist;
    rowAction(row(), "edit").click();

    const detail =
      probe!.models.querySelector<HTMLElement>(".zah-model-detail");
    expect(detail, "点编辑没有进入模型详情").to.exist;
    const summary = probe!.profileSlot.querySelector<HTMLElement>(
      ".zah-profile-summary",
    );
    expect(summary, "进详情后没有配置只读摘要").to.exist;
    expect(summary!.hidden, "进详情后配置只读摘要没有显示").to.equal(false);
    const nameField = withText(
      controls<HTMLInputElement>(probe!.profileSlot, "input"),
      "Magpie",
    )!;
    expect(
      (nameField.closest(".zah-pref-field") as HTMLElement).hidden,
      "进详情后配置名称仍可编辑",
    ).to.equal(true);
    expect(
      (
        exactButton(probe!.profileSlot, "新建供应商配置")
          .parentElement as HTMLElement
      ).hidden,
      "进详情后仍能新建配置",
    ).to.equal(true);

    // 无改动返回：详情收起，配置表单解锁。
    exactButton(probe!.models, "← 返回模型列表").click();
    expect(
      probe!.models.querySelector(".zah-model-detail"),
      "无改动返回后仍停在详情",
    ).to.not.exist;
    expect(summary!.hidden, "返回后配置摘要仍显示").to.equal(true);

    // 配置有未保存修改时进详情先走三选一：取消留在列表且未保存修改保留。
    const savedName = nameField.value;
    setValue(nameField, "没保存的配置名");
    rowAction(row(), "edit").click();
    const dialog = () =>
      probe!.profileSlot.querySelector<HTMLElement>('[role="dialog"]');
    await until(() => dialog() !== null, "配置有未保存修改时进详情先问三选一");
    expect(dialog()!.textContent).to.contain("还有未保存的更改");
    expect(dialog()!.textContent).to.contain("供应商配置的修改还没有保存");
    expect(
      win.document.activeElement,
      "三选一确认层的默认焦点不在取消",
    ).to.equal(dialog()!.querySelector('[data-choice="cancel"]'));
    dialog()!
      .querySelector<HTMLButtonElement>('[data-choice="cancel"]')!
      .click();
    await until(() => dialog() === null, "点取消后确认层收起");
    expect(
      probe!.models.querySelector(".zah-model-detail"),
      "取消后仍进入了模型详情",
    ).to.not.exist;
    expect(nameField.value, "取消后配置的未保存修改丢了").to.equal(
      "没保存的配置名",
    );

    // 放弃修改：丢掉未保存修改并进详情。
    rowAction(row(), "edit").click();
    await until(() => dialog() !== null, "再次进详情先问三选一");
    dialog()!
      .querySelector<HTMLButtonElement>('[data-choice="discard"]')!
      .click();
    await until(
      () => probe!.models.querySelector(".zah-model-detail") !== null,
      "放弃配置的未保存修改后进入模型详情",
    );
    expect(nameField.value, "放弃修改后未保存修改没有回到已保存值").to.equal(
      savedName,
    );

    // 保存并继续：先落盘再进详情。
    exactButton(probe!.models, "← 返回模型列表").click();
    setValue(nameField, "保存并继续的配置名");
    rowAction(row(), "edit").click();
    await until(() => dialog() !== null, "第三次进详情先问三选一");
    dialog()!.querySelector<HTMLButtonElement>('[data-choice="save"]')!.click();
    await until(
      () => probe!.models.querySelector(".zah-model-detail") !== null,
      "保存配置的未保存修改后进入模型详情",
    );
    expect(
      (await readProfiles()).profiles[0].name,
      "保存并继续没有把配置的未保存修改落盘",
    ).to.equal("保存并继续的配置名");
  });

  it("接口公共参数已删除，没有编辑入口，保存后历史值不再落盘", async function () {
    expect(
      controls<HTMLTextAreaElement>(probe!.profileSlot, "textarea"),
      "供应商配置区仍有接口公共参数输入框",
    ).to.have.lengthOf(0);

    const before = await readProfiles();
    await writeJSONFileAtomic(profilesPath(), {
      ...before,
      profiles: before.profiles.map((profile) => ({
        ...profile,
        extraParams: { top_k: 5 },
      })),
    });
    probe!.remove();
    probe = mountProbe();
    const nameInput = () =>
      controls<HTMLInputElement>(probe!.profileSlot, "input").find((input) =>
        (input.placeholder ?? "").includes("Magpie"),
      )!;
    await until(() => nameInput().value !== "", "配置表单异步填充");
    const originalName = nameInput().value;

    setValue(nameInput(), "改名丢弃历史公共参数");
    exactButton(probe!.host, "保存").click();
    await until(
      async () =>
        (await readProfiles()).profiles[0].name === "改名丢弃历史公共参数",
      "改名落盘",
    );
    const saved = await readJSONFile<Record<string, any>>(profilesPath());
    expect(
      saved?.profiles?.[0],
      "保存配置仍把历史公共参数写回磁盘",
    ).not.to.have.property("extraParams");

    // 还原现场：后续用例按原名称断言。
    setValue(nameInput(), originalName);
    exactButton(probe!.host, "保存").click();
    await until(
      async () => (await readProfiles()).profiles[0].name === originalName,
      "配置名还原",
    );
  });

  const addressInput = () =>
    controls<HTMLInputElement>(probe!.profileSlot, "input").find((input) =>
      (input.placeholder ?? "").includes("https://"),
    )!;
  const saveButton = () =>
    probe!.host.querySelector<HTMLButtonElement>(
      "#zah-profile-slot .zah-pref-save",
    )!;
  const savedAddress = () => `${BASE_URL}/models`;

  it("未保存时拉取与测试只读上次已保存的配置，保存后才切到新值", async function () {
    setValue(addressInput(), "http://127.0.0.1:9999/v1");
    exactButton(probe!.profileSlot, "更换密钥").click();
    const keyInput = controls<HTMLInputElement>(
      probe!.profileSlot,
      "input[type=password]",
    )[0];
    setValue(keyInput, "screen-only-key");

    await until(
      () => probe!.dirtyHint()?.hidden === false,
      "模型区持续提示已保存来源",
    );
    expect(probe!.dirtyHint()!.textContent).to.contain("使用已保存配置");

    requests = [];
    probe!.showAddView();
    probe!.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => requests.some((request) => request.url.endsWith("/models")),
      "拉取请求",
    );
    const fetchRequest = requests.find((request) =>
      request.url.endsWith("/models"),
    )!;
    expect(fetchRequest.url, "拉取读了表单里未保存的地址").to.equal(
      savedAddress(),
    );
    expect(fetchRequest.authorization, "拉取读了表单里未保存的密钥").to.equal(
      `Bearer ${TEST_KEY}`,
    );

    requests = [];
    probe!.showAddedView();
    rowAction(
      controls<HTMLElement>(probe!.models, ".zah-model-added-row")[0],
      "test",
    ).click();
    await until(
      () => (probe!.models.textContent ?? "").includes("测试通过"),
      "测试结果",
    );
    const chatRequest = requests.find((request) =>
      request.url.endsWith("/chat/completions"),
    )!;
    expect(chatRequest.url, "测试读了表单里未保存的地址").to.equal(
      `${BASE_URL}/chat/completions`,
    );
    expect(chatRequest.authorization, "测试读了表单里未保存的密钥").to.equal(
      `Bearer ${TEST_KEY}`,
    );
    expect(chatRequest.body.model, "测试没有用已保存的默认模型").to.equal(
      "flow-seed",
    );
    expect(
      chatRequest.body.temperature,
      "测试没有带上已保存的模型生成参数",
    ).to.equal(0.2);
    expect(chatRequest.body.top_p).to.equal(1);
    expect(chatRequest.body.max_tokens).to.equal(undefined);

    // 保存成功后请求切到新值。
    requests = [];
    saveButton().click();
    await until(
      () =>
        requests.some((request) =>
          request.url.startsWith("http://127.0.0.1:9999/v1/models"),
        ),
      "保存后自动用新地址拉取",
    );
    const afterSave = requests.find((request) =>
      request.url.startsWith("http://127.0.0.1:9999/v1/models"),
    )!;
    expect(afterSave.authorization, "保存后拉取仍用旧密钥").to.equal(
      "Bearer screen-only-key",
    );
  });

  it("飞行中保存以最新值胜出，旧响应静默丢弃且不产生第二份未保存修改", async function () {
    payload = modelsPayload(3);
    holdNextModels = true;
    probe!.showAddView();
    probe!.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.fetchButton()?.textContent?.trim() === "正在拉取…",
      "旧拉取开始",
    );

    // 飞行中改地址并保存：保存触发的新拉取用新的保存修订号。
    payload = modelsPayload(2);
    setValue(addressInput(), "http://127.0.0.1:9999/v1");
    await until(() => saveButton().disabled === false, "改地址后保存按钮可用");
    requests = [];
    saveButton().click();
    await until(
      () => probe!.rows().length === 2,
      "新的保存修订号的模型清单落地",
    );
    expect(probe!.status.textContent).to.contain("拉取到 2 个模型");

    await until(() => heldModels.length > 0, "旧请求已发出");
    heldModels.shift()!();
    await Zotero.Promise.delay(200);
    expect(probe!.rows(), "旧响应覆盖了新结果").to.have.lengthOf(2);
    expect(probe!.fetchStatus()?.hidden, "旧响应报了错").to.equal(true);
    expect(probe!.status.textContent, "旧响应给出了成功提示").to.contain(
      "拉取到 2 个模型",
    );
    await until(
      () =>
        probe!.host.querySelector(".zah-save-bar")?.hasAttribute("hidden") ??
        false,
      "保存后不留下第二份未保存修改",
    );
    const stored = await readProfiles();
    expect(
      stored.profiles,
      "旧响应产生了第二份配置的未保存修改",
    ).to.have.lengthOf(1);
    expect(stored.profiles[0].baseURL).to.equal("http://127.0.0.1:9999/v1");
  });

  it("拉取失败只在按钮旁一处提示，改地址后旧错误清除且只留重新拉取", async function () {
    failModels = true;
    probe!.showAddView();
    probe!.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.fetchStatus()?.hidden === false,
      "拉取失败就近提示",
    );
    const error = probe!.fetchStatus()!;
    expect(error.textContent).to.contain("拉取失败");
    expect(error.textContent).to.contain("服务端错误 500");
    expect(
      probe!.status.textContent,
      "拉取失败同时出现在页面状态槽",
    ).to.not.contain("拉取失败");
    expect(
      probe!.fetchButton()!.textContent?.trim(),
      "失败后只给重新拉取",
    ).to.equal("重新拉取");

    setValue(addressInput(), "http://127.0.0.1:9999/v1");
    await until(
      () => probe!.fetchStatus()?.hidden === true,
      "改地址后清除旧拉取错误",
    );
  });

  it("不同配置的拉取互不阻塞：切换后原配置的响应回到原配置", async function () {
    const other = createProfile({
      name: "第二个配置",
      baseURL: BASE_URL,
      keyCipher: (await encryptKey(TEST_KEY)).keyCipher,
    });
    await writeProfiles(upsertProfile(await readProfiles(), other));
    probe!.remove();
    probe = mountProbe();
    await until(
      () =>
        controls<HTMLSelectElement>(probe!.profileSlot, "select").some(
          (select) =>
            Array.from(select.options).some((option) =>
              (option.textContent ?? "").includes("第二个配置"),
            ),
        ),
      "配置下拉读回第二个配置",
    );

    payload = modelsPayload(3);
    holdNextModels = true;
    probe!.showAddView();
    probe!.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.fetchButton()?.textContent?.trim() === "正在拉取…",
      "原配置拉取开始",
    );

    const profileSelect = controls<HTMLSelectElement>(
      probe!.profileSlot,
      "select",
    ).find((select) =>
      Array.from(select.options).some((option) =>
        (option.textContent ?? "").includes("第二个配置"),
      ),
    )!;
    setValue(profileSelect, other.id);
    await until(
      () => probe!.fetchButton()?.disabled === false,
      "另一配置的拉取按钮不被阻塞",
    );
    expect(probe!.rows(), "切换后继承了原配置的模型清单").to.have.lengthOf(0);

    await until(() => heldModels.length > 0, "原配置请求已发出");
    heldModels.shift()!();
    await Zotero.Promise.delay(200);
    expect(probe!.rows(), "原配置的响应污染了当前视图").to.have.lengthOf(0);
    expect(
      probe!.status.textContent,
      "原配置的响应在当前视图给出提示",
    ).to.equal("");

    setValue(profileSelect, fixtureProfileId);
    await until(() => probe!.rows().length === 3, "切回原配置后清单回到原配置");
  });

  it("有未保存修改时切换配置、新建与删除配置都先走三选一", async function () {
    const other = createProfile({
      name: "第二个配置",
      baseURL: BASE_URL,
      keyCipher: (await encryptKey(TEST_KEY)).keyCipher,
    });
    await writeProfiles(upsertProfile(await readProfiles(), other));
    probe!.remove();
    probe = mountProbe();
    await until(
      () =>
        controls<HTMLSelectElement>(probe!.profileSlot, "select").some(
          (select) =>
            Array.from(select.options).some((option) =>
              (option.textContent ?? "").includes("第二个配置"),
            ),
        ),
      "配置下拉读回第二个配置",
    );

    const nameInput = () =>
      controls<HTMLInputElement>(probe!.profileSlot, "input").find((input) =>
        (input.placeholder ?? "").includes("Magpie"),
      )!;
    const profileSelect = () =>
      controls<HTMLSelectElement>(probe!.profileSlot, "select").find((select) =>
        Array.from(select.options).some((option) =>
          (option.textContent ?? "").includes("偏好面板流程探针"),
        ),
      )!;
    const dialog = () =>
      probe!.profileSlot.querySelector<HTMLElement>('[role="dialog"]');
    const choice = (value: string) =>
      dialog()!.querySelector<HTMLButtonElement>(`[data-choice="${value}"]`)!;

    // 切换配置：取消留在原配置且未保存修改保留。
    setValue(nameInput(), "没保存的配置名");
    setValue(profileSelect()!, other.id);
    await until(() => dialog() !== null, "切换配置前先问三选一");
    expect(dialog()!.textContent).to.contain("供应商配置的修改还没有保存");
    choice("cancel").click();
    await until(() => dialog() === null, "取消后确认层收起");
    expect(profileSelect()!.value, "取消后仍切换了配置").to.equal(
      fixtureProfileId,
    );
    expect(nameInput().value, "取消后配置的未保存修改丢了").to.equal(
      "没保存的配置名",
    );

    // 切换配置：放弃修改丢掉未保存修改并切换。
    setValue(profileSelect()!, other.id);
    await until(() => dialog() !== null, "再次切换配置先问三选一");
    choice("discard").click();
    await until(
      () => profileSelect()?.value === other.id,
      "放弃修改后切到目标配置",
    );
    expect(nameInput().value, "放弃修改后没有载入目标配置的已保存值").to.equal(
      "第二个配置",
    );

    // 新建配置：有未保存修改时同样先三选一，放弃后进入新建态。
    setValue(nameInput(), "另一个没保存的名字");
    exactButton(probe!.profileSlot, "新建供应商配置").click();
    await until(() => dialog() !== null, "新建配置前先问三选一");
    choice("discard").click();
    await until(
      () =>
        (profileSelect().selectedOptions[0]?.textContent ?? "").includes(
          "未保存",
        ),
      "放弃修改后进入新建态",
    );
    expect(nameInput().value, "新建态仍带着旧的未保存修改").to.equal("");

    // 删除配置：保存分支先落盘，再继续原有的删除确认层。
    exactButton(probe!.profileSlot, "取消").click();
    await until(
      () => profileSelect()?.value === other.id,
      "取消新建后回到已保存配置",
    );
    setValue(nameInput(), "保存后要删的名字");
    exactButton(probe!.profileSlot, "删除这个配置…").click();
    await until(() => dialog() !== null, "删除配置前先问三选一");
    expect(dialog()!.textContent, "三选一没有说明是哪份未保存修改").to.contain(
      "供应商配置的修改还没有保存",
    );
    choice("save").click();
    await until(
      () => (dialog()?.textContent ?? "").includes("删除供应商配置"),
      "保存后继续删除确认",
    );
    expect(
      (await readProfiles()).profiles.some(
        (profile) => profile.name === "保存后要删的名字",
      ),
      "三选一的保存分支没有把未保存修改落盘",
    ).to.equal(true);
    choice("cancel").click();
    await until(() => dialog() === null, "删除确认取消后收起");
    expect(
      (await readProfiles()).profiles.length,
      "取消删除后配置数变了",
    ).to.equal(2);
  });

  it("详情有未保存内容时切换配置先走三选一：取消留在详情，保存与放弃都能继续切换", async function () {
    const other = createProfile({
      name: "第二个配置",
      baseURL: BASE_URL,
      keyCipher: (await encryptKey(TEST_KEY)).keyCipher,
    });
    await writeProfiles(upsertProfile(await readProfiles(), other));
    probe!.remove();
    probe = mountProbe();
    const profileSelect = () =>
      controls<HTMLSelectElement>(probe!.profileSlot, "select").find((select) =>
        Array.from(select.options).some((option) =>
          (option.textContent ?? "").includes("偏好面板流程探针"),
        ),
      );
    await until(
      () =>
        Array.from(profileSelect()?.options ?? []).some((option) =>
          (option.textContent ?? "").includes("第二个配置"),
        ),
      "配置下拉读回第二个配置",
    );
    const dialog = () =>
      probe!.profileSlot.querySelector<HTMLElement>('[role="dialog"]');
    const choice = (value: string) =>
      dialog()!.querySelector<HTMLButtonElement>(`[data-choice="${value}"]`)!;
    const detail = () =>
      probe!.models.querySelector<HTMLElement>(".zah-model-detail");
    const displayName = () =>
      detail()!.querySelector<HTMLInputElement>(
        'input[placeholder*="侧边栏显示用"]',
      )!;

    rowAction(
      controls<HTMLElement>(probe!.models, ".zah-model-added-row")[0],
      "edit",
    ).click();
    expect(detail(), "点编辑没有进入模型详情").to.exist;
    displayName().value = "详情里没保存的名字";
    displayName().dispatchEvent(new win.Event("input", { bubbles: true }));

    // 取消：留在详情，未保存修改保留。
    setValue(profileSelect()!, other.id);
    await until(() => dialog() !== null, "详情有改动时切配置先问三选一");
    expect(dialog()!.textContent).to.contain("正在编辑的模型还没有保存");
    choice("cancel").click();
    await until(() => dialog() === null, "取消后确认层收起");
    expect(detail(), "取消后离开了详情").to.exist;
    expect(displayName().value, "取消后模型详情的未保存修改丢了").to.equal(
      "详情里没保存的名字",
    );

    // 保存并继续：先落盘模型，再切到目标配置。
    setValue(profileSelect()!, other.id);
    await until(() => dialog() !== null, "再次切配置先问三选一");
    choice("save").click();
    await until(
      () => profileSelect()?.value === other.id,
      "保存详情后切到目标配置",
    );
    expect(detail(), "切配置后详情没有收起").to.not.exist;
    expect(
      modelsOf(await readProfiles(), fixtureProfileId)[0].displayName,
      "保存并继续没有把模型详情的未保存修改落盘",
    ).to.equal("详情里没保存的名字");
  });

  it("飞行中的旧配置响应不改动当前配置的视图与分页", async function () {
    const other = createProfile({
      name: "第二个配置",
      baseURL: BASE_URL,
      keyCipher: (await encryptKey(TEST_KEY)).keyCipher,
    });
    await writeProfiles(upsertProfile(await readProfiles(), other));
    probe!.remove();
    probe = mountProbe();
    const profileSelect = () =>
      controls<HTMLSelectElement>(probe!.profileSlot, "select").find((select) =>
        Array.from(select.options).some((option) =>
          (option.textContent ?? "").includes("第二个配置"),
        ),
      );
    await until(
      () =>
        Array.from(profileSelect()?.options ?? []).some((option) =>
          (option.textContent ?? "").includes("第二个配置"),
        ),
      "配置下拉读回第二个配置",
    );

    // 原配置没有模型：它的响应落地会把视图切到「添加模型」。
    payload = modelsPayload(23);
    holdNextModels = true;
    probe!.showAddView();
    probe!.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.fetchButton()?.textContent?.trim() === "正在拉取…",
      "原配置拉取开始",
    );

    // 切到第二个配置并翻到第 2 页。
    setValue(profileSelect()!, other.id);
    await until(
      () => probe!.fetchButton()?.textContent?.trim() === "拉取",
      "第二个配置的拉取按钮可用",
    );
    probe!.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.rows().length === MODEL_PAGE_SIZE,
      "第二个配置首屏 20 行",
    );
    const pager = () => probe!.models.querySelector<HTMLElement>(".zah-pager")!;
    pagerButton(pager(), "next").click();
    await until(
      () => pager().querySelector("span")?.textContent === "2 / 2",
      "第二个配置翻到第 2 页",
    );

    await until(() => heldModels.length > 0, "原配置请求已发出");
    heldModels.shift()!();
    await Zotero.Promise.delay(200);
    expect(
      pager().querySelector("span")?.textContent,
      "旧配置的响应把当前配置的分页重置了",
    ).to.equal("2 / 2");
    expect(probe!.rows(), "旧配置的响应改动了当前配置的行").to.have.lengthOf(3);

    // 视图同理：当前配置停在「已添加」时，旧响应不该把它切回「添加模型」。
    setValue(profileSelect()!, fixtureProfileId);
    await until(() => probe!.rows().length === 3, "切回原配置后清单回到原配置");
    holdNextModels = true;
    probe!.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.fetchButton()?.textContent?.trim() === "正在拉取…",
      "原配置第二次拉取开始",
    );
    setValue(profileSelect()!, other.id);
    probe!.showAddedView();
    await until(
      () => probe!.models.querySelector(".zah-model-empty") !== null,
      "第二个配置停在已添加视图",
    );
    await until(() => heldModels.length > 0, "原配置第二次请求已发出");
    heldModels.shift()!();
    await Zotero.Promise.delay(200);
    expect(
      probe!.models.querySelector(".zah-model-row"),
      "旧配置的响应把当前配置切回了添加视图",
    ).to.not.exist;
    expect(
      probe!.models.querySelector(".zah-model-empty"),
      "旧配置的响应清掉了当前配置的已添加视图",
    ).to.exist;
  });

  it("模型详情的未保存修改不点亮配置保存栏：2s 已保存提示收起后配置保存栏仍隐藏", async function () {
    const nameInput = () =>
      controls<HTMLInputElement>(probe!.profileSlot, "input").find((input) =>
        (input.placeholder ?? "").includes("Magpie"),
      )!;
    const configSaveBar = () =>
      probe!.profileSlot.querySelector<HTMLElement>(".zah-save-bar")!;

    setValue(nameInput(), "改过的配置名");
    exactButton(probe!.host, "保存").click();
    await until(
      () => (configSaveBar().textContent ?? "").includes("已保存"),
      "保存后出现已保存提示",
    );

    // 2s 窗口内进详情并改动：配置保存栏只由配置的未保存修改点亮，详情用自己的保存栏表达。
    probe!.showAddedView();
    rowAction(
      controls<HTMLElement>(probe!.models, ".zah-model-added-row")[0],
      "edit",
    ).click();
    const detail = () =>
      probe!.models.querySelector<HTMLElement>(".zah-model-detail");
    expect(
      detail(),
      `点编辑后没有进入模型详情；状态槽「${probe!.status.textContent}」`,
    ).to.exist;
    const displayName = detail()!.querySelector<HTMLInputElement>(
      'input[placeholder*="侧边栏显示用"]',
    )!;
    displayName.value = "详情里没保存的名字";
    displayName.dispatchEvent(new win.Event("input", { bubbles: true }));
    expect(probe!.models.textContent, "详情保存栏没有表达未保存").to.contain(
      "有未保存的更改",
    );

    await Zotero.Promise.delay(2200);
    expect(
      configSaveBar().hidden,
      "模型详情的未保存修改把配置保存栏点亮了：同一个偏好面板出现两个保存栏",
    ).to.equal(true);
    expect(probe!.models.textContent, "详情保存栏丢了未保存状态").to.contain(
      "有未保存的更改",
    );
  });

  it("模型没有档位时详情只给未勾选的手动启用开关，没有档位下拉", async function () {
    probe!.showAddedView();
    const row = controls<HTMLElement>(probe!.models, ".zah-model-added-row")[0];
    rowAction(row, "edit").click();
    const detail =
      probe!.models.querySelector<HTMLElement>(".zah-model-detail");
    expect(detail, "点编辑没有进入模型详情").to.exist;
    expect(
      detail!.querySelectorAll("select"),
      "没有档位仍出现选择器",
    ).to.have.lengthOf(0);
    const manualLabel = Array.from<HTMLElement>(
      detail!.querySelectorAll(".zah-pref-checkbox"),
    ).find((label) => (label.textContent ?? "").trim() === "手动启用思考强度");
    expect(manualLabel, "没有档位时没有出现手动启用思考强度开关").to.exist;
    expect(
      manualLabel!.querySelector<HTMLInputElement>("input[type=checkbox]")!
        .checked,
      "手动启用思考强度开关默认不是关闭的",
    ).to.equal(false);
  });

  it("模型详情选思考强度：选项与提示、未保存修改、改后测试标回未验证", async function () {
    const base = await readProfiles();
    modelsOf(base, fixtureProfileId)[0].reasoningLevels = [
      "none",
      "low",
      "high",
      "max",
    ];
    await writeProfiles(base);
    probe!.remove();
    probe = mountProbe();
    await until(
      () =>
        controls<HTMLElement>(probe!.models, ".zah-model-added-row").length ===
        1,
      "带档位的模型列表重新填充",
    );

    const row = () =>
      controls<HTMLElement>(probe!.models, ".zah-model-added-row")[0];
    const verifyState = () => row().dataset.verifyState;
    const detail = () =>
      probe!.models.querySelector<HTMLElement>(".zah-model-detail");
    const reasoningSelect = () =>
      detail()!.querySelector<HTMLSelectElement>(".zah-pref-select")!;
    const reasoningHint = () =>
      reasoningSelect()
        .closest(".zah-pref-field")!
        .querySelector<HTMLElement>(".zah-pref-hint");

    // 未设置时测试成功：请求不带 reasoning_effort，默认模型已验证。
    requests = [];
    rowAction(row(), "test").click();
    await until(
      () => (row().textContent ?? "").includes("测试通过"),
      "模型测试通过",
    );
    expect(
      "reasoning_effort" in requests[0].body,
      "未设置思考强度时请求仍带了 reasoning_effort",
    ).to.equal(false);
    expect(verifyState(), "测试通过后默认模型仍标未验证").to.equal("verified");

    rowAction(row(), "edit").click();
    expect(detail(), "点编辑没有进入模型详情").to.exist;
    expect(
      selectOptions(reasoningSelect()).map((option) => option.value),
      "思考强度选择器选项不是未设置加四档",
    ).to.deep.equal(["", "none", "low", "high", "max"]);
    expect(selectOptions(reasoningSelect())[0].textContent).to.equal(
      "未设置（按接口默认）",
    );
    expect(reasoningSelect().value).to.equal("");
    expect(reasoningHint(), "思考强度下拉框下方仍有冗余提示行").to.not.exist;
    expect(
      exactButton(detail()!, "保存模型").disabled,
      "未改动时保存模型仍可用",
    ).to.equal(true);

    setValue(reasoningSelect(), "high");
    expect(
      exactButton(detail()!, "保存模型").disabled,
      "改思考强度后保存模型仍不可用",
    ).to.equal(false);

    // 返回时走未保存修改三选一：取消留下，放弃不落盘。
    exactButton(probe!.models, "← 返回模型列表").click();
    const dialog = () =>
      probe!.models.querySelector<HTMLElement>('[role="dialog"]');
    await until(() => dialog() !== null, "返回时被未保存修改拦住");
    expect(dialog()!.textContent).to.contain("还有未保存的更改");
    dialog()!
      .querySelector<HTMLButtonElement>('[data-choice="cancel"]')!
      .click();
    await until(() => dialog() === null, "取消后确认层收起");
    expect(detail(), "取消后离开了详情").to.exist;
    expect(reasoningSelect().value, "取消后未保存的档位丢了").to.equal("high");
    exactButton(probe!.models, "← 返回模型列表").click();
    await until(() => dialog() !== null, "再次返回被未保存修改拦住");
    dialog()!
      .querySelector<HTMLButtonElement>('[data-choice="discard"]')!
      .click();
    await until(() => detail() === null, "放弃修改后回到列表");
    expect(
      modelsOf(await readProfiles(), fixtureProfileId)[0].reasoningEffort,
      "放弃修改仍写入了思考强度",
    ).to.equal(undefined);

    // 选中档位保存后落盘，默认模型的测试结果标回未验证。
    rowAction(row(), "edit").click();
    expect(reasoningSelect().value, "重新打开没有回填未设置").to.equal("");
    setValue(reasoningSelect(), "high");
    exactButton(detail()!, "保存模型").click();
    await until(
      async () =>
        modelsOf(await readProfiles(), fixtureProfileId)[0].reasoningEffort ===
        "high",
      "思考强度落盘",
    );
    await until(() => detail() === null, "保存后回到列表");
    expect(verifyState(), "改思考强度后测试结果没有标回未验证").to.equal(
      "unverified",
    );
    expect(row().textContent, "改思考强度后旧测试结果仍显示").not.to.contain(
      "测试通过",
    );

    // 重新打开回填已保存档位；选回未设置保存会删掉字段。
    rowAction(row(), "edit").click();
    expect(reasoningSelect().value, "重新打开没有回填已保存档位").to.equal(
      "high",
    );
    setValue(reasoningSelect(), "");
    exactButton(detail()!, "保存模型").click();
    await until(
      async () =>
        !(
          "reasoningEffort" in
          modelsOf(await readProfiles(), fixtureProfileId)[0]
        ),
      "选回未设置后落盘删掉字段",
    );
  });

  it("改供应商配置的接口地址保存后，该配置下全部模型的测试结果一并作废", async function () {
    const base = await readProfiles();
    const second = createModel({
      modelName: "flow-extra",
      displayName: "Flow Extra",
    });
    await writeProfiles(upsertModel(base, fixtureProfileId, second));
    probe!.remove();
    probe = mountProbe();
    await until(
      () =>
        controls<HTMLElement>(probe!.models, ".zah-model-added-row").length ===
        2,
      "两个已添加模型",
    );

    const rowOf = (name: string) =>
      controls<HTMLElement>(probe!.models, ".zah-model-added-row").find((row) =>
        (row.textContent ?? "").includes(name),
      )!;
    for (const name of ["Flow Seed", "Flow Extra"]) {
      rowAction(rowOf(name), "test").click();
      await until(
        () => (rowOf(name).textContent ?? "").includes("测试通过"),
        `${name} 测试通过`,
      );
    }

    const address = controls<HTMLInputElement>(
      probe!.profileSlot,
      "input",
    ).find((input) => /^https?:\/\//.test(input.value))!;
    setValue(address, "http://127.0.0.1:8790/v1");
    exactButton(probe!.host, "保存").click();
    await until(
      async () =>
        (await readProfiles()).profiles[0]?.baseURL ===
        "http://127.0.0.1:8790/v1",
      "改地址保存落盘",
    );
    await until(
      () =>
        ["Flow Seed", "Flow Extra"].every(
          (name) => !(rowOf(name).textContent ?? "").includes("测试通过"),
        ),
      "改地址后两行的测试结果都清空",
    );
    expect(
      rowOf("Flow Seed").dataset.verifyState,
      "改地址后默认模型没有标回未验证",
    ).to.equal("unverified");
  });

  it("改供应商配置的密钥保存后，该配置下全部模型的测试结果一并作废", async function () {
    const base = await readProfiles();
    const second = createModel({
      modelName: "flow-extra",
      displayName: "Flow Extra",
    });
    await writeProfiles(upsertModel(base, fixtureProfileId, second));
    probe!.remove();
    probe = mountProbe();
    await until(
      () =>
        controls<HTMLElement>(probe!.models, ".zah-model-added-row").length ===
        2,
      "两个已添加模型",
    );

    const rowOf = (name: string) =>
      controls<HTMLElement>(probe!.models, ".zah-model-added-row").find((row) =>
        (row.textContent ?? "").includes(name),
      )!;
    for (const name of ["Flow Seed", "Flow Extra"]) {
      rowAction(rowOf(name), "test").click();
      await until(
        () => (rowOf(name).textContent ?? "").includes("测试通过"),
        `${name} 测试通过`,
      );
    }

    const savedKey = (await readProfiles()).profiles[0]?.keyCipher;
    exactButton(probe!.profileSlot, "更换密钥").click();
    const keyInput = controls<HTMLInputElement>(
      probe!.profileSlot,
      "input[type=password]",
    )[0];
    setValue(keyInput, `${TEST_KEY}-rotated`);
    exactButton(probe!.host, "保存").click();
    await until(async () => {
      const keyCipher = (await readProfiles()).profiles[0]?.keyCipher;
      return !!keyCipher && keyCipher !== savedKey;
    }, "改密钥保存落盘");
    await until(
      () =>
        ["Flow Seed", "Flow Extra"].every(
          (name) => !(rowOf(name).textContent ?? "").includes("测试通过"),
        ),
      "改密钥后两行的测试结果都清空",
    );
    expect(
      rowOf("Flow Seed").dataset.verifyState,
      "改密钥后默认模型没有标回未验证",
    ).to.equal("unverified");
  });
});
