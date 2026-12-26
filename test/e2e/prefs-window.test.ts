// e2e S2-7：在真实偏好面板窗口（Zotero.PreferencePanes 注册的 pane）里走完整供应商配置路径，
// 再回到侧边栏验证模型切换。假 OpenAI 兼容服务走回环 socket，不访问外网。
import { conversationFilePath } from "../../src/modules/conversation/store";
import { decryptKey } from "../../src/modules/profiles/secrets";
import {
  emptyProfilesDocument,
  modelsOf,
} from "../../src/modules/profiles/schema";
import { resolveModel } from "../../src/modules/profiles/resolve";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import type { SidebarHandle } from "../../src/modules/ui/sidebar";
import { mountSidebar } from "../../src/modules/ui/sidebar";
import { until } from "./harness";
import { createSidebarHost } from "./sidebarHost";

const TEST_KEY = "sk-seam2-seam2-test-key";
const FAKE_PORT = 18787;
const FAKE_BASE_URL = `http://127.0.0.1:${FAKE_PORT}/v1`;
const PROFILE_NAME = "真实偏好面板假接口";
const CHAT_PATH = "/v1/chat/completions";
const MODELS_PATH = "/v1/models";

const MODEL_LIST_DATA = [
  {
    id: "fake-alpha",
    object: "model",
    display_name: "Alpha",
    context_window: 128000,
    modalities: { input: ["text", "image"] },
  },
  { id: "fake-beta", object: "model", display_name: "Beta" },
  { id: "fake-gamma", object: "model" },
];

interface FakeRequest {
  method: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

/** 关流/关窗时对端可能已经断开，socket 与窗口的关闭失败不影响断言。 */
function trySilently(action: () => void): void {
  try {
    action();
  } catch {
    return;
  }
}

interface FakeServer {
  requests: FakeRequest[];
  close(): void;
}

/** 只监听回环地址的假服务：响应体固定为 ASCII JSON，Content-Length 按字节算。 */
function startFakeServer(port: number): FakeServer {
  const classes = Components.classes as any;
  const interfaces = Components.interfaces as any;
  const server = classes["@mozilla.org/network/server-socket;1"].createInstance(
    interfaces.nsIServerSocket,
  );
  server.init(port, true, -1);
  const requests: FakeRequest[] = [];

  const respond = (request: FakeRequest): string => {
    if (request.path === MODELS_PATH) {
      return JSON.stringify({ object: "list", data: MODEL_LIST_DATA });
    }
    if (request.path === CHAT_PATH) {
      return JSON.stringify({
        id: "chatcmpl-fake",
        object: "chat.completion",
        model: "fake-alpha",
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: "OK" },
            finish_reason: "stop",
          },
        ],
      });
    }
    return JSON.stringify({ error: { message: "not found" } });
  };

  server.asyncListen({
    onSocketAccepted(_socket: any, transport: any) {
      const input = transport.openInputStream(0, 0, 0);
      const output = transport.openOutputStream(0, 0, 0);
      const stream = classes[
        "@mozilla.org/scriptableinputstream;1"
      ].createInstance(interfaces.nsIScriptableInputStream);
      stream.init(input);
      const timer = classes["@mozilla.org/timer;1"].createInstance(
        interfaces.nsITimer,
      );
      let buffer = "";
      let answered = false;

      const shutdown = () => {
        trySilently(() => timer.cancel());
        trySilently(() => stream.close());
        trySilently(() => output.close());
        trySilently(() => transport.close(0));
      };

      const tick = () => {
        if (answered) {
          return;
        }
        try {
          const available = stream.available();
          if (available > 0) {
            buffer += stream.read(available);
          }
        } catch {
          shutdown();
          return;
        }
        const headEnd = buffer.indexOf("\r\n\r\n");
        if (headEnd < 0) {
          return;
        }
        const lines = buffer.slice(0, headEnd).split("\r\n");
        const [method, path] = lines[0].split(" ");
        const headers: Record<string, string> = {};
        for (const line of lines.slice(1)) {
          const colon = line.indexOf(":");
          if (colon > 0) {
            headers[line.slice(0, colon).trim().toLowerCase()] = line
              .slice(colon + 1)
              .trim();
          }
        }
        const length = Number(headers["content-length"] ?? "0");
        const body = buffer.slice(headEnd + 4);
        if (body.length < length) {
          return;
        }
        answered = true;
        const request = { method, path, headers, body };
        requests.push(request);
        const payload = respond(request);
        const head =
          "HTTP/1.1 200 OK\r\n" +
          "Content-Type: application/json\r\n" +
          `Content-Length: ${new TextEncoder().encode(payload).length}\r\n` +
          "Connection: close\r\nCache-Control: no-store\r\n\r\n";
        const source = classes[
          "@mozilla.org/io/string-input-stream;1"
        ].createInstance(interfaces.nsIStringInputStream);
        source.data = head + payload;
        output.writeFrom(source, source.available());
        // 写完立刻关 socket 可能让客户端收到 RST（带请求体的 POST 更容易撞上），
        // 延后一拍关闭，让响应先被读完。
        timer.initWithCallback(shutdown, 20, interfaces.nsITimer.TYPE_ONE_SHOT);
      };

      timer.initWithCallback(tick, 5, interfaces.nsITimer.TYPE_REPEATING_SLACK);
    },
    onStopListening() {},
  });

  return {
    requests,
    close() {
      trySilently(() => server.close());
    },
  };
}

function buttons(root: ParentNode, text: string): HTMLButtonElement[] {
  return Array.from<HTMLButtonElement>(root.querySelectorAll("button")).filter(
    (button) => (button.textContent ?? "").trim() === text,
  );
}

function button(root: ParentNode, text: string): HTMLButtonElement {
  const found = buttons(root, text)[0];
  expect(found, `缺少「${text}」按钮`).to.exist;
  return found;
}

/** 已添加行的操作只按 data-action 找：图标按钮没有文案。 */
function rowAction(row: ParentNode, action: string): HTMLButtonElement {
  const found = row.querySelector<HTMLButtonElement>(
    `[data-action="${action}"]`,
  );
  expect(found, `缺少 data-action="${action}" 按钮`).to.exist;
  return found!;
}

function rowActions(row: ParentNode): string[] {
  return Array.from<HTMLButtonElement>(
    row.querySelectorAll(".zah-model-added-actions button"),
  ).map((candidate) => candidate.dataset.action ?? "");
}

function selectors(root: ParentNode): HTMLSelectElement[] {
  return Array.from(root.querySelectorAll("select"));
}

function selectOptions(select: HTMLSelectElement): HTMLOptionElement[] {
  return Array.from(select.options) as HTMLOptionElement[];
}

function elementSnapshot(root: ParentNode): Element[] {
  return Array.from(root.querySelectorAll("*"));
}

/** 顺序与节点身份都不变才算控件树没被重建。 */
function sameElements(left: Element[], right: Element[]): boolean {
  return (
    left.length === right.length &&
    left.every((node, index) => node === right[index])
  );
}

function baseURLInput(root: ParentNode): HTMLInputElement {
  const found = Array.from<HTMLInputElement>(
    root.querySelectorAll("input[type=text]"),
  ).find((input) => (input.placeholder ?? "").includes("https://"));
  expect(found, "供应商配置区缺少接口地址输入框").to.exist;
  return found!;
}

function nameInput(root: ParentNode): HTMLInputElement {
  const found = Array.from<HTMLInputElement>(
    root.querySelectorAll("input[type=text]"),
  ).find((input) => (input.placeholder ?? "").includes("Magpie"));
  expect(found, "供应商配置区缺少名称输入框").to.exist;
  return found!;
}

function extraParamsInputs(root: ParentNode): HTMLTextAreaElement[] {
  return Array.from<HTMLTextAreaElement>(
    root.querySelectorAll("textarea"),
  ).filter((area) => (area.placeholder ?? "").includes("公共参数"));
}

function providerSelect(root: ParentNode): HTMLSelectElement {
  const found = selectors(root).find((select) =>
    selectOptions(select).some((option) => option.value === "__custom__"),
  );
  expect(found, "供应商配置区缺少服务商下拉").to.exist;
  return found!;
}

function profileSelect(root: ParentNode): HTMLSelectElement {
  const found = selectors(root)[0];
  expect(found, "供应商配置区缺少供应商配置下拉").to.exist;
  return found;
}

/** 保存栏只在新建或有未保存修改时出现；已保存且未改动时整个隐藏。 */
function saveBar(root: ParentNode): HTMLElement {
  const found = root.querySelector<HTMLElement>(".zah-save-bar");
  expect(found, "供应商配置区缺少保存栏").to.exist;
  return found!;
}

function fieldError(root: ParentNode, label: string): HTMLElement | undefined {
  const field = Array.from<HTMLElement>(
    root.querySelectorAll(".zah-pref-field"),
  )
    .concat(
      Array.from<HTMLElement>(root.querySelectorAll(".zah-profile-field")),
    )
    .find(
      (node) =>
        (node.querySelector(".zah-pref-label span")?.textContent ?? "") ===
        label,
    );
  return field?.querySelector<HTMLElement>(".zah-pref-error") ?? undefined;
}

function fieldValue(root: ParentNode, label: string): string {
  const error = fieldError(root, label);
  return error && !error.hidden ? (error.textContent ?? "") : "";
}

describe("S2-7 真实偏好面板窗口里的供应商配置", function () {
  this.timeout(60000);

  let win: any;
  let doc: Document;
  let paneId = "";
  let server: FakeServer;
  let original: Awaited<ReturnType<typeof readProfiles>>;
  let originalLastProfileId = "";
  let hadAddonGlobal = false;
  let profileId = "";
  let handle: SidebarHandle | null = null;
  let panelBody: HTMLElement | null = null;
  let conversationKey = "";

  const setValue = (
    element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
    value: string,
  ) => {
    element.value = value;
    element.dispatchEvent(new win.Event("input", { bubbles: true }));
    element.dispatchEvent(new win.Event("change", { bubbles: true }));
  };

  const profileSlot = () => doc.getElementById("zah-profile-slot")!;
  const modelsSlot = () => doc.getElementById("zah-models-slot")!;
  const modelTestStatus = () =>
    doc.getElementById("zah-model-test-status")?.textContent ?? "";
  const profileSlotStatus = () =>
    doc.querySelector("#zah-profile-slot .zah-pref-status")?.textContent ?? "";
  const modelRows = () =>
    Array.from(modelsSlot().querySelectorAll(".zah-model-row"));
  const addedRows = () =>
    Array.from<HTMLElement>(
      modelsSlot().querySelectorAll(".zah-model-added-row"),
    );
  /** 按「默认」徽标认默认行：「设为默认」按钮文案也含默认两字。 */
  const defaultRow = () =>
    addedRows().find((row) =>
      Array.from<HTMLElement>(row.querySelectorAll(".zah-badge")).some(
        (badge) => (badge.textContent ?? "").trim() === "默认",
      ),
    );
  const modelBoxes = () =>
    Array.from<HTMLInputElement>(
      modelsSlot().querySelectorAll("input[type=checkbox]"),
    );

  async function openPane(): Promise<void> {
    const opened = Zotero.Utilities.Internal.openPreferences(paneId) as any;
    expect(opened, "未能打开真实偏好面板窗口").to.exist;
    win = opened;
    await until(
      () =>
        win.document?.documentElement?.getAttribute("windowtype") ===
        "zotero:pref",
      "偏好面板窗口就绪",
      { timeoutMs: 8000 },
    );
    doc = win.document;
    await until(
      () => (profileSlot()?.children.length ?? 0) >= 5,
      "偏好面板挂载配置表单",
      { timeoutMs: 8000 },
    );
    // 配置下拉的 option 只在 readProfiles() 解析完后的 refreshSelectors() 里建，
    // 比控件骨架晚一步。
    await until(
      () => (selectors(profileSlot())[0]?.options.length ?? 0) > 0,
      "配置下拉异步填充",
      { timeoutMs: 8000 },
    );
  }

  async function closePane(): Promise<void> {
    trySilently(() => win?.close());
    // window.closed 在 close() 当刻就变 true，但窗口还在卸载；不复用正在关闭的窗口
    await until(() => !win || win.closed === true, "偏好面板窗口关闭", {
      timeoutMs: 8000,
    });
    await until(
      () => !Services.wm.getMostRecentWindow("zotero:pref"),
      "偏好面板窗口从窗口管理器移除",
      { timeoutMs: 8000 },
    );
  }

  before(async function () {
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
    original = await readProfiles();
    originalLastProfileId = readLastProfileId();
    await writeProfiles(emptyProfilesDocument());
    writeLastProfileId("");

    server = startFakeServer(FAKE_PORT);
    const pane = Zotero.PreferencePanes.pluginPanes.find(
      (candidate: any) => candidate.pluginID === instance.data.config.addonID,
    );
    expect(pane, "插件没有注册偏好面板").to.exist;
    paneId = pane!.id!;
    await openPane();
  });

  after(async function () {
    handle?.dispose();
    handle = null;
    panelBody?.remove();
    panelBody = null;
    if (conversationKey) {
      await IOUtils.remove(conversationFilePath(conversationKey), {
        ignoreAbsent: true,
      });
    }
    await closePane();
    server.close();
    await writeProfiles(original);
    writeLastProfileId(originalLastProfileId);
    if (!hadAddonGlobal) {
      Reflect.deleteProperty(globalThis, "addon");
    }
  });

  const tempOptionShown = () =>
    Array.from(profileSelect(profileSlot()).options).some((option) =>
      (option.textContent ?? "").includes("新建供应商配置（未保存）"),
    );

  const startCreate = async () => {
    if (!tempOptionShown()) {
      button(doc, "新建供应商配置").click();
    }
    await until(tempOptionShown, "进入新建态", { timeoutMs: 8000 });
    await until(
      () => saveBar(profileSlot()).hidden === false,
      "进入新建后出现保存栏",
      { timeoutMs: 8000 },
    );
  };

  /** 保存栏的「已保存」短暂提示会保留 2s，断言隐藏前先等它收起。 */
  const untilSaveBarHidden = () =>
    until(() => saveBar(profileSlot()).hidden === true, "保存栏已收起", {
      timeoutMs: 8000,
    });

  // #13 S2-6.7「清空对话需要二次确认」已被 #29 作废，spec 过时：入口已移除，这里断言的是它不存在。
  it("单页无编号无引导：无 ①②③④ 标题、无清空全部对话，空配置直接是普通新建表单", async function () {
    const text = doc.documentElement!.textContent ?? "";
    expect(text, "偏好面板仍有步骤编号").to.not.match(/[①②③④]/);
    expect(
      text,
      "偏好面板仍有「已按读文献场景预填推荐值」引导文案",
    ).to.not.contain("预填推荐值");
    expect(
      doc.getElementById("zah-clear-conversations"),
      "偏好面板仍有清空全部对话入口",
    ).to.not.exist;
    expect(
      doc.documentElement!.textContent ?? "",
      "偏好面板文案仍出现清空全部对话",
    ).to.not.contain("清空全部对话");

    // 空配置：没有进度恢复、没有强制测试门槛，直接就是可填写的新建表单。
    const select = profileSelect(profileSlot());
    expect(
      select.options[0].textContent,
      "空配置没有直接进入新建表单",
    ).to.contain("新建供应商配置（未保存）");
    expect(saveBar(profileSlot()).hidden, "新建态应显示保存栏").to.equal(false);
    expect(
      doc.querySelector<HTMLButtonElement>("#zah-profile-slot .zah-pref-save")
        ?.textContent,
      "新建态保存按钮文案不对",
    ).to.contain("创建供应商配置");
    expect(nameInput(profileSlot()).value).to.equal("");
    expect(baseURLInput(profileSlot()).hidden, "接口地址应常驻可见").to.equal(
      false,
    );
    expect(providerSelect(profileSlot()).hidden, "服务商应常驻可见").to.equal(
      false,
    );
    expect(
      (await readProfiles()).profiles.length,
      "未经保存不应产生空配置",
    ).to.equal(0);
  });

  it("新建只进内存：填表不落盘，首个有效保存才写盘并自动拉取一次", async function () {
    await startCreate();
    expect(
      profileSelect(profileSlot()).options[0].textContent,
      "新建态顶部下拉应标出未保存",
    ).to.contain("新建供应商配置（未保存）");

    setValue(baseURLInput(profileSlot()), FAKE_BASE_URL);
    setValue(nameInput(profileSlot()), PROFILE_NAME);
    const key = profileSlot().querySelector<HTMLInputElement>(
      "input[type=password]",
    )!;
    expect(key, "新建态缺少密钥输入框").to.exist;
    expect(key.hidden, "新建态密钥输入框应可见").to.equal(false);
    setValue(key!, TEST_KEY);

    expect(
      (await readProfiles()).profiles.length,
      "填表过程中不应提前落盘",
    ).to.equal(0);

    server.requests.length = 0;
    const save = doc.querySelector<HTMLButtonElement>(
      "#zah-profile-slot .zah-pref-save",
    )!;
    expect(save.disabled, "填完必填项后保存仍不可用").to.equal(false);
    expect(save.textContent, "新建态保存按钮文案").to.contain("创建供应商配置");
    save.click();

    await until(
      () => server.requests.some((request) => request.path === MODELS_PATH),
      "保存后自动发出模型拉取请求",
      { timeoutMs: 8000 },
    );
    await until(
      () => modelRows().length === MODEL_LIST_DATA.length,
      "模型清单渲染",
      { timeoutMs: 8000 },
    );
    await until(
      () => modelTestStatus().includes("拉取到"),
      "模型清单拉取反馈",
      { timeoutMs: 8000 },
    );

    // 真实 fetch 可能对同一 GET 做一次网络层重试；请求条数由 prefs-flow 的注入
    // transport 用例精确断言「一次」，这里只锁定保存确实触发了拉取。
    expect(
      server.requests.filter((request) => request.path === MODELS_PATH).length,
      "保存后没有自动拉取模型",
    ).to.be.greaterThan(0);
    const fetchRequest = server.requests.find(
      (request) => request.path === MODELS_PATH,
    )!;
    expect(fetchRequest.method).to.equal("GET");
    expect(
      fetchRequest.headers.authorization,
      "拉取模型请求没有带测试密钥",
    ).to.equal(`Bearer ${TEST_KEY}`);

    const stored = await readProfiles();
    expect(stored.profiles).to.have.lengthOf(1);
    profileId = stored.profiles[0].id;
    expect(stored.profiles[0].name).to.equal(PROFILE_NAME);
    expect(stored.profiles[0].baseURL).to.equal(FAKE_BASE_URL);
    expect(
      await decryptKey(stored.profiles[0].keyCipher),
      "偏好面板保存的密钥解不回测试值",
    ).to.equal(TEST_KEY);
    expect(
      profileSelect(profileSlot()).value,
      "保存后顶部下拉选中新配置",
    ).to.equal(profileId);
    expect(modelRows().length).to.equal(MODEL_LIST_DATA.length);
    expect(modelBoxes().every((box) => box.checked === false)).to.equal(true);
  });

  it("无效输入留在原页并在字段就近报错，取消后丢弃未保存修改", async function () {
    const profilesBefore = (await readProfiles()).profiles.length;
    const savedName = nameInput(profileSlot()).value;
    const savedAddress = baseURLInput(profileSlot()).value;
    await startCreate();
    setValue(baseURLInput(profileSlot()), "api.example.com/v1");
    setValue(nameInput(profileSlot()), "坏地址配置");
    const save = doc.querySelector<HTMLButtonElement>(
      "#zah-profile-slot .zah-pref-save",
    )!;
    save.click();
    await until(
      () => fieldValue(profileSlot(), "接口地址").length > 0,
      "接口地址就近报错",
      { timeoutMs: 8000 },
    );
    expect(fieldValue(profileSlot(), "接口地址")).to.contain("http");
    expect(
      fieldValue(profileSlot(), "密钥"),
      "新建未填密钥应就近报错",
    ).to.contain("密钥");
    expect((await readProfiles()).profiles.length, "无效保存不应落盘").to.equal(
      profilesBefore,
    );
    expect(
      baseURLInput(profileSlot()).dataset.invalid,
      "地址输入框应标为无效",
    ).to.equal("true");
    expect(
      profileSelect(profileSlot()).options[0].textContent,
      "无效保存后仍留在新建页",
    ).to.contain("新建供应商配置（未保存）");

    // 取消新建：回到上次已保存的工作区，错误与未保存修改都清掉。
    button(profileSlot(), "取消").click();
    await until(
      () => saveBar(profileSlot()).hidden === true,
      "取消新建后保存栏隐藏",
      { timeoutMs: 8000 },
    );
    expect(baseURLInput(profileSlot()).value).to.equal(savedAddress);
    expect(nameInput(profileSlot()).value).to.equal(savedName);
    expect(fieldValue(profileSlot(), "接口地址")).to.equal("");
    expect(
      baseURLInput(profileSlot()).dataset.invalid,
      "取消后无效标记应清除",
    ).to.equal(undefined);
  });

  it("勾选模型并添加后已添加视图列出模型，首个自动成为默认，没有第二个默认选择器", async function () {
    for (const id of ["fake-alpha", "fake-beta"]) {
      const box = modelBoxes().find((candidate) => candidate.value === id);
      expect(box, `模型清单缺少 ${id} 勾选项`).to.exist;
      box!.checked = true;
      box!.dispatchEvent(new win.Event("change", { bubbles: true }));
    }
    button(modelsSlot(), "添加勾选的模型").click();

    await until(
      () => modelTestStatus().includes("已添加"),
      "添加模型的结果反馈",
      { timeoutMs: 8000 },
    );
    expect(modelTestStatus()).to.contain("已添加 2 个模型");

    const stored = await readProfiles();
    const models = modelsOf(stored, profileId);
    expect(
      models.map((model) => model.modelName).sort(),
      "勾选添加后 profiles.json 里的模型不对",
    ).to.deep.equal(["fake-alpha", "fake-beta"]);
    expect(
      models.find((model) => model.modelName === "fake-alpha")?.multimodal,
      "拉取到的多模态标记没有写进模型",
    ).to.equal(true);

    // 唯一的默认模型入口在已添加行：模型区里不再有模型下拉。
    expect(
      selectors(modelsSlot()),
      "模型区仍有第二个默认模型选择器",
    ).to.have.lengthOf(0);

    const persistedDefault = models.find((model) => model.isDefault);
    expect(persistedDefault, "添加模型后落盘里没有默认模型").to.exist;
    const rows = addedRows();
    expect(rows, "已添加视图没有列出刚添加的模型").to.have.lengthOf(2);
    const marked = defaultRow();
    expect(marked, "已添加视图没有标出默认模型").to.exist;
    expect(marked!.textContent).to.contain(
      persistedDefault!.displayName ?? persistedDefault!.modelName,
    );
    expect(rowActions(marked!), "默认模型行的操作不对").to.deep.equal([
      "default",
      "test",
      "edit",
      "remove",
    ]);
  });

  it("模型详情只改当前模型：保存后不新增条目、不触发拉取，配置表单同时只读", async function () {
    const before = modelsOf(await readProfiles(), profileId);
    expect(
      buttons(doc.documentElement!, "新增模型"),
      "页面仍有新增模型按钮",
    ).to.have.lengthOf(0);
    const text = doc.documentElement!.textContent ?? "";
    expect(text, "页面仍有手动新增模型入口").to.not.contain("新增模型");
    expect(text, "仍有手输模型名的回退文案").to.not.contain("回退");
    expect(text).to.not.contain("接口不支持 /models");

    const current = before.find((model) => model.isDefault)!;
    const row = addedRows().find((candidate) =>
      (candidate.textContent ?? "").includes(
        current.displayName ?? current.modelName,
      ),
    )!;
    expect(row, "已添加视图缺少默认模型行").to.exist;
    rowAction(row, "edit").click();

    const detail = modelsSlot().querySelector<HTMLElement>(".zah-model-detail");
    expect(detail, "点编辑没有进入模型详情").to.exist;

    // 配置编辑器与详情互斥：字段隐藏，只剩只读摘要，没有配置保存栏。
    expect(
      (nameInput(profileSlot()).closest(".zah-pref-field") as HTMLElement)
        .hidden,
      "进详情后名称仍可编辑",
    ).to.equal(true);
    expect(
      (baseURLInput(profileSlot()).closest(".zah-pref-field") as HTMLElement)
        .hidden,
      "进详情后接口地址仍可编辑",
    ).to.equal(true);
    expect(
      (
        profileSelect(profileSlot()).closest(
          ".zah-profile-field",
        ) as HTMLElement
      ).hidden,
      "进详情后仍能切换供应商配置",
    ).to.equal(true);
    const summary = profileSlot().querySelector<HTMLElement>(
      ".zah-profile-summary",
    );
    expect(summary, "进详情后没有只读摘要").to.exist;
    expect(summary!.hidden, "只读摘要没有显示").to.equal(false);
    expect(summary!.textContent).to.contain(PROFILE_NAME);
    expect(summary!.textContent).to.contain(FAKE_BASE_URL);
    expect(summary!.textContent).to.contain("••••");
    // 摘要只列事实，不写「正在编辑模型详情，配置先只读」这类说明：
    // 视图切换已经是「← 返回模型列表」，表单也已经被隐藏，再说一遍是噪音。
    expect(summary!.textContent, "摘要里仍有重复的操作说明").to.not.match(
      /正在编辑|先只读|可继续修改/,
    );
    expect(saveBar(profileSlot()).hidden, "详情态仍显示配置保存栏").to.equal(
      true,
    );

    const displayNameInput = detail!.querySelector<HTMLInputElement>(
      'input[placeholder*="侧边栏显示用"]',
    )!;
    const renamed = `${current.displayName ?? current.modelName} 改名`;
    setValue(displayNameInput, renamed);

    // 真实窗口里逐项启用生成参数：摘要跟着变，保存后只落这一项。
    const genSend = detail!.querySelector<HTMLInputElement>(
      'input[data-gen-send="temperature"]',
    )!;
    genSend.checked = true;
    genSend.dispatchEvent(new win.Event("change", { bubbles: true }));
    setValue(
      detail!.querySelector<HTMLInputElement>(
        'input[data-gen-value="temperature"]',
      )!,
      "0.2",
    );
    expect(
      detail!.querySelector(".zah-model-detail-summary")?.textContent,
      "勾选生成参数后摘要没有改成已启用 N 项",
    ).to.equal("已启用 1 项");
    server.requests.length = 0;
    button(detail!, "保存模型").click();
    await until(
      async () =>
        modelsOf(await readProfiles(), profileId).some(
          (model) => model.id === current.id && model.displayName === renamed,
        ),
      "显示名保存后落盘",
      { timeoutMs: 8000 },
    );
    const after = modelsOf(await readProfiles(), profileId);
    expect(
      after.map((model) => model.modelName).sort(),
      "保存模型详情时多出了模型",
    ).to.deep.equal(before.map((model) => model.modelName).sort());
    expect(
      after.some((model) => !model.modelName.trim()),
      "落盘里出现空模型",
    ).to.equal(false);
    expect(
      after.find((model) => model.id === current.id)!.generationParams,
      "真实窗口里保存的生成参数没有落盘",
    ).to.deep.equal({ temperature: 0.2 });
    await Zotero.Promise.delay(100);
    expect(
      server.requests.filter((request) => request.path === MODELS_PATH),
      "只改模型详情不应触发模型拉取",
    ).to.have.lengthOf(0);

    // 保存后回到列表，配置表单解锁。
    await until(
      () => modelsSlot().querySelector(".zah-model-detail") === null,
      "保存模型后回到列表",
      { timeoutMs: 8000 },
    );
    expect(
      (nameInput(profileSlot()).closest(".zah-pref-field") as HTMLElement)
        .hidden,
      "返回后名称仍锁定",
    ).to.equal(false);
    expect(
      profileSlot().querySelector<HTMLElement>(".zah-profile-summary")!.hidden,
      "返回后只读摘要仍显示",
    ).to.equal(true);

    // 还原现场：后面的用例按显示名断言模型菜单。
    const renamedRow = addedRows().find((candidate) =>
      (candidate.textContent ?? "").includes(renamed),
    )!;
    rowAction(renamedRow, "edit").click();
    setValue(
      modelsSlot().querySelector<HTMLInputElement>(
        'input[placeholder*="侧边栏显示用"]',
      )!,
      current.displayName ?? current.modelName,
    );
    const restoreSend = modelsSlot().querySelector<HTMLInputElement>(
      'input[data-gen-send="temperature"]',
    )!;
    restoreSend.checked = false;
    restoreSend.dispatchEvent(new win.Event("change", { bubbles: true }));
    button(modelsSlot(), "保存模型").click();
    await until(
      async () =>
        modelsOf(await readProfiles(), profileId).some(
          (model) =>
            model.id === current.id &&
            model.displayName === current.displayName,
        ),
      "显示名改回落盘",
      { timeoutMs: 8000 },
    );
    expect(
      modelsOf(await readProfiles(), profileId).find(
        (model) => model.id === current.id,
      )!.generationParams,
      "还原现场时没有把生成参数改回未启用",
    ).to.equal(undefined);
  });

  it("在已添加行设为默认后只有它被标记为默认，没记住模型时侧边栏解析到新默认", async function () {
    expect(
      selectors(modelsSlot()),
      "模型区仍有第二个默认模型选择器",
    ).to.have.lengthOf(0);
    const betaRow = addedRows().find((row) =>
      (row.textContent ?? "").includes("Beta"),
    )!;
    expect(betaRow, "已添加视图缺少 Beta 行").to.exist;
    rowAction(betaRow, "default").click();

    await until(
      async () =>
        modelsOf(await readProfiles(), profileId).some(
          (model) =>
            model.modelName === "fake-beta" && model.isDefault === true,
        ),
      "Beta 落盘为默认模型",
      { timeoutMs: 8000 },
    );
    const models = modelsOf(await readProfiles(), profileId);
    expect(
      models.filter((model) => model.isDefault).map((model) => model.modelName),
      "默认模型标记不唯一或落错",
    ).to.deep.equal(["fake-beta"]);
    const marked = defaultRow();
    expect(marked, "已添加行没有把新默认标出来").to.exist;
    expect(marked!.textContent, "新默认不是 Beta").to.contain("Beta");
    expect(rowActions(marked!), "新默认行没有测试动作").to.include("test");
    // 侧边栏按落盘解析默认模型：没记住模型的对话用新默认。
    expect(
      resolveModel(await readProfiles(), profileId)?.model.modelName,
      "侧边栏没有用新默认模型",
    ).to.equal("fake-beta");
  });

  it("已有密钥只显示掩码与更换入口，更换时输入框为空，取消更换回到掩码", async function () {
    await untilSaveBarHidden();
    const mask = profileSlot().querySelector<HTMLElement>(".zah-key-mask");
    expect(mask, "已有密钥缺少掩码").to.exist;
    expect(mask!.hidden, "已有密钥时掩码应可见").to.equal(false);
    expect(mask!.textContent).to.match(/^•+$/);
    const keyInput = profileSlot().querySelector<HTMLInputElement>(
      "input[type=password]",
    )!;
    expect(keyInput.hidden, "已有密钥时输入框应隐藏").to.equal(true);
    expect(
      profileSlot().textContent ?? "",
      "界面不应回显明文密钥",
    ).to.not.contain(TEST_KEY);
    expect(
      doc.documentElement!.outerHTML,
      "DOM 属性里不应出现明文密钥",
    ).to.not.contain(TEST_KEY);

    button(profileSlot(), "更换密钥").click();
    await until(() => keyInput.hidden === false, "点更换密钥后输入框出现", {
      timeoutMs: 8000,
    });
    expect(keyInput.value, "更换时输入框应为空").to.equal("");
    expect(keyInput.placeholder).to.contain("新的密钥");
    expect(saveBar(profileSlot()).hidden, "仅点更换未输入不算脏").to.equal(
      true,
    );

    button(profileSlot(), "取消更换").click();
    await until(() => keyInput.hidden === true, "取消更换后回到掩码", {
      timeoutMs: 8000,
    });
    expect(mask!.hidden).to.equal(false);
  });

  it("手改地址自动切自定义且服务商与地址常驻可见；选服务商填地址但不覆盖手改名称", async function () {
    const address = baseURLInput(profileSlot());
    const provider = providerSelect(profileSlot());
    expect(address.hidden, "地址应常驻可见").to.equal(false);
    expect(provider.hidden, "服务商应常驻可见").to.equal(false);
    expect(address.value).to.equal(FAKE_BASE_URL);
    expect(provider.value, "非内置供应商地址应显示自定义").to.equal(
      "__custom__",
    );

    const name = nameInput(profileSlot());
    setValue(name, "手写名称");
    const preset = selectOptions(provider).find((option) =>
      (option.textContent ?? "").includes("MiniMax"),
    )!;
    setValue(provider, preset.value);
    expect(address.value, "选服务商应填入地址").to.equal(preset.value);
    expect(name.value, "已手改的名称不应被内置供应商覆盖").to.equal("手写名称");
    expect(provider.value).to.equal(preset.value);

    setValue(address, `${preset.value}/proxy`);
    expect(provider.value, "手改地址应自动切为自定义").to.equal("__custom__");
    expect(
      fieldValue(profileSlot(), "接口地址"),
      "手改地址后不应残留报错",
    ).to.equal("");

    // 取消：恢复上次已保存的名称、地址与服务商。
    button(profileSlot(), "取消").click();
    await until(
      () => saveBar(profileSlot()).hidden === true,
      "取消后保存栏隐藏",
      { timeoutMs: 8000 },
    );
    expect(nameInput(profileSlot()).value).to.equal(PROFILE_NAME);
    expect(baseURLInput(profileSlot()).value).to.equal(FAKE_BASE_URL);
    expect(providerSelect(profileSlot()).value).to.equal("__custom__");
  });

  it("仅改名称保存不拉取；改地址保存自动拉取一次", async function () {
    setValue(nameInput(profileSlot()), "改名不拉取");
    server.requests.length = 0;
    await until(
      () => saveBar(profileSlot()).hidden === false,
      "改名后出现保存栏",
      { timeoutMs: 8000 },
    );
    doc
      .querySelector<HTMLButtonElement>("#zah-profile-slot .zah-pref-save")!
      .click();
    await until(
      async () => (await readProfiles()).profiles[0].name === "改名不拉取",
      "改名落盘",
      { timeoutMs: 8000 },
    );
    await Zotero.Promise.delay(150);
    expect(
      server.requests.filter((request) => request.path === MODELS_PATH),
      "仅改名称不应触发拉取",
    ).to.have.lengthOf(0);

    setValue(baseURLInput(profileSlot()), `${FAKE_BASE_URL}/v2`);
    server.requests.length = 0;
    await until(
      () => saveBar(profileSlot()).hidden === false,
      "改地址后出现保存栏",
      { timeoutMs: 8000 },
    );
    doc
      .querySelector<HTMLButtonElement>("#zah-profile-slot .zah-pref-save")!
      .click();
    await until(
      () => server.requests.some((request) => request.path === "/v1/v2/models"),
      "改地址保存后自动拉取",
      { timeoutMs: 8000 },
    );
    await until(
      () => saveBar(profileSlot()).hidden === true,
      "保存后保存栏隐藏",
      { timeoutMs: 8000 },
    );
    expect(
      server.requests.filter((request) => request.path === "/v1/v2/models")
        .length,
      "改地址保存后没有自动拉取",
    ).to.be.greaterThan(0);
    expect(baseURLInput(profileSlot()).value).to.equal(`${FAKE_BASE_URL}/v2`);

    // 还原现场：后续用例按原地址与名称断言。
    setValue(baseURLInput(profileSlot()), FAKE_BASE_URL);
    setValue(nameInput(profileSlot()), PROFILE_NAME);
    server.requests.length = 0;
    await until(
      () => saveBar(profileSlot()).hidden === false,
      "还原修改后出现保存栏",
      { timeoutMs: 8000 },
    );
    doc
      .querySelector<HTMLButtonElement>("#zah-profile-slot .zah-pref-save")!
      .click();
    await until(
      async () => (await readProfiles()).profiles[0].baseURL === FAKE_BASE_URL,
      "地址还原落盘",
      { timeoutMs: 8000 },
    );
    await until(
      () =>
        server.requests.filter((request) => request.path === MODELS_PATH)
          .length >= 1,
      "还原地址后自动拉取",
      { timeoutMs: 8000 },
    );
    await until(
      () => saveBar(profileSlot()).hidden === true,
      "还原后保存栏隐藏",
      { timeoutMs: 8000 },
    );
  });

  it("关闭并重开偏好面板后读回配置、密钥与模型", async function () {
    await closePane();
    await openPane();

    await until(
      () =>
        Array.from(profileSelect(profileSlot()).options).some(
          (option) => (option.textContent ?? "") === PROFILE_NAME,
        ),
      "重开后配置下拉读回名称",
      { timeoutMs: 8000 },
    );
    expect(profileSelect(profileSlot()).value).to.equal(profileId);
    expect(saveBar(profileSlot()).hidden, "重开后无改动不显示保存栏").to.equal(
      true,
    );

    expect(nameInput(profileSlot()).value, "重开后配置名称没填回表单").to.equal(
      PROFILE_NAME,
    );
    expect(
      baseURLInput(profileSlot()).value,
      "重开后接口地址没填回表单",
    ).to.equal(FAKE_BASE_URL);
    expect(
      extraParamsInputs(profileSlot()),
      "重开后仍有接口公共参数输入框",
    ).to.have.lengthOf(0);

    // 密钥状态是异步解密后才写上的，等它出现再断言
    const keyStatus = () =>
      profileSlot()
        .querySelector(".zah-pref-hint[role=status]")
        ?.textContent?.trim() ?? "";
    await until(() => keyStatus() !== "", "重开后密钥状态文案就绪", {
      timeoutMs: 8000,
    });
    expect(
      ["密钥已加密保存", "密钥以明文保存（系统密钥库不可用）"],
      "重开后密钥状态文案不对",
    ).to.include(keyStatus());
    expect(
      profileSlot().querySelector<HTMLInputElement>("input[type=password]")
        ?.hidden,
      "重开后已有密钥仍应只显示掩码",
    ).to.equal(true);

    const reopened = addedRows();
    expect(
      reopened.map((row) => row.textContent ?? "").join("|"),
      "重开后已添加视图丢了模型",
    ).to.contain("Alpha");
    expect(
      reopened.map((row) => row.textContent ?? "").join("|"),
      "重开后默认模型标记丢了",
    ).to.contain("Beta");
    expect(
      defaultRow()?.textContent ?? "",
      "重开后标为默认的不是 Beta",
    ).to.contain("Beta");
  });

  it("侧边栏模型菜单能切到偏好面板里添加的模型", async function () {
    const mainWin: any = Zotero.getMainWindow();
    const mainDoc: Document = mainWin.document;
    conversationKey = `ZAHWIN${Date.now().toString(36).toUpperCase()}`;
    const host = createSidebarHost(mainDoc);
    const thread = mainDoc.createElement("div");
    thread.className = "zah-thread";
    thread.setAttribute("data-zah", "thread");
    const composer = mainDoc.createElement("div");
    composer.className = "zah-composer";
    composer.setAttribute("data-zah", "composer");
    host.append(thread, composer);
    mainDoc.documentElement!.append(host);
    panelBody = host;

    handle = await mountSidebar({
      body: host,
      attachmentKey: conversationKey,
      libraryID: 1,
      title: "注意力机制综述",
      abstract: "本文综述注意力机制。",
      setHeaderTitle() {},
    });

    const modelButton =
      host.querySelector<HTMLButtonElement>(".zah-model-button");
    expect(modelButton, "侧边栏缺少模型按钮").to.exist;
    modelButton!.click();

    const items = Array.from<HTMLElement>(
      mainDoc.querySelectorAll(".zah-model-menu .zah-menu-item"),
    );
    expect(items.length, "模型菜单没有列出偏好面板里添加的模型").to.equal(2);
    expect(
      mainDoc.querySelector(".zah-model-menu .zah-menu-group")?.textContent,
      "模型菜单缺少配置分组名",
    ).to.equal(PROFILE_NAME);
    const current = items.filter(
      (item) => item.getAttribute("aria-selected") === "true",
    );
    expect(
      current.map((item) => item.textContent),
      "模型菜单没有勾选当前默认模型",
    ).to.deep.equal(["Beta"]);

    const alpha = items.find((item) =>
      (item.textContent ?? "").includes("Alpha"),
    );
    expect(alpha, "模型菜单缺少 Alpha").to.exist;
    alpha!.click();

    await until(
      () => (modelButton!.textContent ?? "").includes("Alpha"),
      "切换模型后侧边栏按钮更新",
      { timeoutMs: 8000 },
    );
    expect(modelButton!.textContent).to.contain(PROFILE_NAME);

    modelButton!.click();
    const reopened = Array.from<HTMLElement>(
      mainDoc.querySelectorAll(".zah-model-menu .zah-menu-item"),
    );
    expect(
      reopened
        .filter((item) => item.getAttribute("aria-selected") === "true")
        .map((item) => item.textContent),
      "切换后菜单没有把 Alpha 标记为当前模型",
    ).to.deep.equal(["Alpha"]);
    reopened[0].click();
  });

  it("反复开关偏好面板不累积 DOM 与挂载实例", async function () {
    const sample = async () => {
      const counts = {
        nodes: doc.querySelectorAll("*").length,
        textareas: doc.querySelectorAll("textarea").length,
        pickers: doc.querySelectorAll("#zah-model-picker").length,
        selects: selectors(profileSlot()).length,
        modelItems: doc.querySelectorAll("#zah-model-items").length,
      };
      return counts;
    };
    await closePane();
    await openPane();
    const first = await sample();
    const rounds: Array<typeof first> = [];
    for (let round = 0; round < 3; round++) {
      await closePane();
      await openPane();
      rounds.push(await sample());
    }
    for (const round of rounds) {
      expect(round, "开关偏好面板后 pane 里的挂载实例累积").to.deep.equal(
        first,
      );
    }
    expect(first.pickers, "模型清单容器重复").to.equal(1);
    // 配置表单已无 textarea（接口公共参数不再可编辑），模型区也不会创建。
    expect(first.textareas, "textarea 数量异常").to.equal(0);
  });

  it("浏览服务商选项时下拉不被摘出文档，地址输入框常驻", function () {
    const provider = providerSelect(profileSlot());
    const address = baseURLInput(profileSlot());
    expect(provider.isConnected, "服务商下拉初始就不在文档里").to.equal(true);
    expect(address.isConnected, "地址输入框初始就不在文档里").to.equal(true);
    const nodes = elementSnapshot(profileSlot());
    for (const option of selectOptions(provider)) {
      provider.value = option.value;
      provider.dispatchEvent(new win.Event("change", { bubbles: true }));
      expect(
        provider.isConnected,
        `浏览服务商「${option.textContent}」时服务商下拉被摘出文档`,
      ).to.equal(true);
      expect(
        sameElements(nodes, elementSnapshot(profileSlot())),
        `浏览服务商「${option.textContent}」时供应商配置区控件树被重建`,
      ).to.equal(true);
      expect(
        address.hidden,
        `浏览服务商「${option.textContent}」时地址输入框被隐藏`,
      ).to.equal(false);
      expect(
        address.disabled,
        `浏览服务商「${option.textContent}」时地址输入框被禁用`,
      ).to.equal(false);
    }
    button(profileSlot(), "取消").click();
  });

  it("悬停接口地址下拉不处于过渡中，原生下拉不会逐帧重建选项", async function () {
    const provider = providerSelect(profileSlot());
    // 只观察悬停本身：先等挂载期的样式过渡结束
    await until(
      () => provider.getAnimations().length === 0,
      "接口地址下拉挂载期过渡结束",
      { timeoutMs: 8000 },
    );
    const utils = (win as any).windowUtils;
    expect(utils, "Zotero 主窗口没有 windowUtils").to.exist;
    // 部分构建缺 windowUtils.sendMouseEvent（Zotero 差异，非插件 API）：能力检测后跳过，
    // 这些构建上的可信指针路径没有覆盖。
    if (typeof utils.sendMouseEvent !== "function") {
      this.skip();
    }
    const rect = provider.getBoundingClientRect();
    utils.sendMouseEvent(
      "mousemove",
      Math.round(rect.left + 10),
      Math.round(rect.top + rect.height / 2),
      0,
      0,
      0,
      false,
      0,
      0,
    );
    await until(
      () => provider.matches(":hover"),
      "合成指针落到接口地址下拉上",
      { timeoutMs: 8000 },
    );
    const running: string[] = [];
    for (let i = 0; i < 12; i++) {
      for (const animation of provider.getAnimations()) {
        running.push(
          String(
            (animation as unknown as { transitionProperty?: string })
              .transitionProperty ?? animation.playState,
          ),
        );
      }
      await Zotero.Promise.delay(25);
    }
    expect(
      running,
      "悬停接口地址下拉时它在播过渡：原生下拉按它的计算样式逐帧重建选项，表现为悬停灰高亮闪动",
    ).to.deep.equal([]);
  });

  it("切换当前配置时不重建配置下拉本身，模型下拉跟着切换；新建后仍能切回旧配置", async function () {
    await startCreate();
    setValue(nameInput(profileSlot()), "第二个配置");
    setValue(baseURLInput(profileSlot()), "https://second.example.com/v1");
    const key = profileSlot().querySelector<HTMLInputElement>(
      "input[type=password]",
    )!;
    setValue(key!, "second-key");
    server.requests.length = 0;
    doc
      .querySelector<HTMLButtonElement>("#zah-profile-slot .zah-pref-save")!
      .click();
    await until(
      async () => (await readProfiles()).profiles.length === 2,
      "第二个配置落盘",
      { timeoutMs: 8000 },
    );
    const extraId = profileSelect(profileSlot()).value;
    expect(extraId, "新建保存后没有选中新配置").to.not.equal(profileId);

    const select = profileSelect(profileSlot());
    const nodes = elementSnapshot(profileSlot());
    setValue(select, profileId);
    expect(
      sameElements(nodes, elementSnapshot(profileSlot())),
      "切换配置时供应商配置区控件树被重建",
    ).to.equal(true);
    expect(
      profileSelect(profileSlot()).value,
      "切换配置后选中的不是目标配置",
    ).to.equal(profileId);
    expect(
      nameInput(profileSlot()).value,
      "切换后名称没有回到已保存值",
    ).to.equal(PROFILE_NAME);
    // 上一步保存留下的「已保存」提示要占 2s，等它收起再看保存栏；有未保存改动时它不会收起。
    await untilSaveBarHidden();
    expect(
      saveBar(profileSlot()).hidden,
      "切换到已保存配置后不应显示保存栏",
    ).to.equal(true);

    expect(
      addedRows()
        .map((row) => row.textContent ?? "")
        .join("|"),
      "切换配置后模型区没有跟着切换",
    ).to.contain("Alpha");
    expect(
      defaultRow()?.textContent ?? "",
      "切换配置后标为默认的不是落盘默认模型",
    ).to.contain("Beta");

    // 详情是干净的：切配置会收起详情并解锁配置表单。
    rowAction(addedRows()[0], "edit").click();
    expect(
      modelsSlot().querySelector(".zah-model-detail"),
      "点编辑没有进入模型详情",
    ).to.exist;
    setValue(select, extraId);
    await until(
      () => profileSelect(profileSlot()).value === extraId,
      "选中多建的配置",
      { timeoutMs: 8000 },
    );
    expect(
      modelsSlot().querySelector(".zah-model-detail"),
      "切配置后详情没有收起",
    ).to.not.exist;
    expect(
      (nameInput(profileSlot()).closest(".zah-pref-field") as HTMLElement)
        .hidden,
      "切配置后配置表单仍被详情锁定",
    ).to.equal(false);
    expect(nameInput(profileSlot()).value, "切到第二个配置后名称不对").to.equal(
      "第二个配置",
    );

    // 删除配置先出确认层：默认焦点在取消，危险按钮叫「删除配置」。
    button(profileSlot(), "删除这个配置…").click();
    const dialog = () => doc.querySelector<HTMLElement>('[role="dialog"]');
    await until(() => dialog() !== null, "删除配置的确认层出现", {
      timeoutMs: 8000,
    });
    expect(
      dialog()!.textContent,
      "没有模型时不应声称有模型被移除",
    ).to.not.contain("个模型会一起移除");
    expect(
      dialog()!.textContent,
      "确认层没有说明已有对话会回退到哪里",
    ).to.contain("已有对话会保留，但会回退到「真实偏好面板假接口」");
    const cancelChoice = dialog()!.querySelector<HTMLButtonElement>(
      '[data-choice="cancel"]',
    )!;
    expect(cancelChoice.textContent?.trim()).to.equal("取消");
    expect(doc.activeElement, "删除配置确认层的默认焦点不在取消").to.equal(
      cancelChoice,
    );
    const confirmChoice = dialog()!.querySelector<HTMLButtonElement>(
      '[data-choice="confirm"]',
    )!;
    expect(confirmChoice.textContent?.trim(), "危险按钮名字不对").to.equal(
      "删除配置",
    );
    expect(confirmChoice.className, "危险按钮没有危险样式").to.contain(
      "zah-pref-danger",
    );

    // 取消不删除。
    cancelChoice.click();
    await until(() => dialog() === null, "点取消后确认层收起", {
      timeoutMs: 8000,
    });
    expect(
      (await readProfiles()).profiles.length,
      "取消后仍删除了配置",
    ).to.equal(2);

    button(profileSlot(), "删除这个配置…").click();
    await until(() => dialog() !== null, "再次打开确认层", { timeoutMs: 8000 });
    dialog()!
      .querySelector<HTMLButtonElement>('[data-choice="confirm"]')!
      .click();
    await until(
      async () => (await readProfiles()).profiles.length === 1,
      "确认后删除多建的配置",
      { timeoutMs: 8000 },
    );
    expect(
      profileSelect(profileSlot()).value,
      "删除后没有回退到唯一配置",
    ).to.equal(profileId);
  });

  it("新建态取消后恢复原工作区：模型、选择、反馈与撤销状态回到上次已保存", async function () {
    // 预置：在原配置里移除默认模型 Beta，制造可撤销的移除记录。
    const before = modelsOf(await readProfiles(), profileId);
    expect(before.length, "预置模型数量").to.be.greaterThan(0);
    const betaRow = () =>
      addedRows().find((row) => (row.textContent ?? "").includes("Beta"))!;
    rowAction(betaRow(), "remove").click();
    await until(
      async () => modelsOf(await readProfiles(), profileId).length === 1,
      "预置移除落盘",
      { timeoutMs: 8000 },
    );
    const undoBar = () =>
      modelsSlot().querySelector<HTMLElement>(".zah-model-undo");
    expect(undoBar(), "预置移除后没有撤销条").to.exist;

    await startCreate();
    expect(modelRows().length, "新建态不应继承旧配置的模型清单").to.equal(0);
    setValue(nameInput(profileSlot()), "会被放弃的未保存修改");
    setValue(baseURLInput(profileSlot()), "https://discard.example.com/v1");

    button(profileSlot(), "取消").click();
    await until(
      () => saveBar(profileSlot()).hidden === true,
      "取消新建后保存栏隐藏",
      { timeoutMs: 8000 },
    );
    expect(profileSelect(profileSlot()).value, "取消新建后回到原配置").to.equal(
      profileId,
    );
    expect(nameInput(profileSlot()).value).to.equal(PROFILE_NAME);
    expect(baseURLInput(profileSlot()).value).to.equal(FAKE_BASE_URL);
    expect(fieldValue(profileSlot(), "名称"), "取消后不应残留报错").to.equal(
      "",
    );
    expect(
      addedRows()
        .map((row) => row.textContent ?? "")
        .join("|"),
      "取消新建后已添加视图应恢复",
    ).to.contain("Alpha");
    expect((await readProfiles()).profiles.length, "取消新建不应落盘").to.equal(
      1,
    );
    // 撤销状态要回到取消前：移除仍在、仍可撤销。
    expect(undoBar(), "取消新建后撤销条丢了").to.exist;
    expect(undoBar()!.textContent, "撤销条文案不对").to.contain("已移除");
    button(undoBar()!, "撤销").click();
    await until(
      async () => modelsOf(await readProfiles(), profileId).length === 2,
      "取消新建后撤销仍能恢复模型",
      { timeoutMs: 8000 },
    );
  });

  it("删除最后一个配置要确认，删除后回到普通空态表单", async function () {
    const modelCount = modelsOf(await readProfiles(), profileId).length;
    expect(modelCount, "预置模型数量").to.be.greaterThan(0);
    button(profileSlot(), "删除这个配置…").click();
    const dialog = () => doc.querySelector<HTMLElement>('[role="dialog"]');
    await until(() => dialog() !== null, "删除最后一个配置的确认层出现", {
      timeoutMs: 8000,
    });
    expect(
      dialog()!.textContent,
      "确认层没有说明这个配置下的模型会被移除",
    ).to.contain(`这个配置下的 ${modelCount} 个模型会一起移除`);
    expect(
      dialog()!.textContent,
      "没有其他可用配置时对话后果说明不准确",
    ).to.contain("已有对话会保留，但新建有效配置前不能继续提问");
    expect(dialog()!.textContent).to.not.contain("回退到");
    dialog()!
      .querySelector<HTMLButtonElement>('[data-choice="confirm"]')!
      .click();

    await until(
      async () => (await readProfiles()).profiles.length === 0,
      "删除最后一个配置",
      { timeoutMs: 8000 },
    );
    expect(
      profileSelect(profileSlot()).options[0].textContent,
      "删除最后一个配置后没有回到普通空态表单",
    ).to.contain("新建供应商配置（未保存）");
    expect(nameInput(profileSlot()).value).to.equal("");
    expect(baseURLInput(profileSlot()).value).to.equal("");
    expect(
      doc.querySelector<HTMLButtonElement>("#zah-profile-slot .zah-pref-save")
        ?.textContent,
      "空态表单的保存按钮文案不对",
    ).to.contain("创建供应商配置");
    expect(modelRows().length, "空态仍渲染模型清单").to.equal(0);
    expect(addedRows().length, "空态仍渲染模型").to.equal(0);
    expect(modelsSlot().textContent).to.contain("保存后自动拉取模型");
  });

  it("完整路径：新建 → 保存 → 拉取 → 添加 → 设默认 → 编辑 → 测试 → 移除撤销 → 删除配置回空态", async function () {
    // 起点是上一条用例删完最后一个配置后的普通空态。
    expect(
      (await readProfiles()).profiles,
      "路径起点不是空态",
    ).to.have.lengthOf(0);
    expect(nameInput(profileSlot()).value, "空态表单不为空").to.equal("");
    expect(addedRows(), "空态仍渲染模型").to.have.lengthOf(0);

    // 1. 新建并保存：首个有效保存才落盘，地址与密钥保存后自动拉取一次。
    server.requests.length = 0;
    setValue(baseURLInput(profileSlot()), FAKE_BASE_URL);
    setValue(nameInput(profileSlot()), PROFILE_NAME);
    setValue(
      profileSlot().querySelector<HTMLInputElement>("input[type=password]")!,
      TEST_KEY,
    );
    button(profileSlot(), "创建供应商配置").click();
    await until(
      () => server.requests.some((request) => request.path === MODELS_PATH),
      "保存后自动拉取模型",
      { timeoutMs: 8000 },
    );
    await until(
      () => modelRows().length === MODEL_LIST_DATA.length,
      "模型清单渲染",
      { timeoutMs: 8000 },
    );
    const created = (await readProfiles()).profiles[0];
    expect(created, "新建后没有落盘").to.exist;
    profileId = created.id;
    expect(profileSelect(profileSlot()).value, "下拉没有选中新配置").to.equal(
      profileId,
    );
    await until(
      () =>
        server.requests.some(
          (request) =>
            request.path === MODELS_PATH && !!request.headers.authorization,
        ),
      "拉取请求头记录完整",
      { timeoutMs: 8000 },
    );
    expect(
      server.requests.find((request) => request.path === MODELS_PATH)!.headers
        .authorization,
      "拉取请求没带测试密钥",
    ).to.equal(`Bearer ${TEST_KEY}`);

    // 2. 添加两个模型，首个自动成为默认，模型区没有第二个默认选择器。
    for (const id of ["fake-alpha", "fake-beta"]) {
      const box = modelBoxes().find((candidate) => candidate.value === id);
      expect(box, `模型清单缺少 ${id} 勾选项`).to.exist;
      box!.checked = true;
      box!.dispatchEvent(new win.Event("change", { bubbles: true }));
    }
    button(modelsSlot(), "添加勾选的模型").click();
    await until(() => addedRows().length === 2, "已添加视图列出两个模型", {
      timeoutMs: 8000,
    });
    expect(
      selectors(modelsSlot()),
      "模型区出现第二个默认选择器",
    ).to.have.lengthOf(0);

    // 3. 设默认：唯一入口在已添加行，立即生效并写盘。
    const betaRow = () =>
      addedRows().find((row) => (row.textContent ?? "").includes("Beta"))!;
    rowAction(betaRow(), "default").click();
    await until(
      async () =>
        modelsOf(await readProfiles(), profileId).some(
          (model) =>
            model.modelName === "fake-beta" && model.isDefault === true,
        ),
      "Beta 落盘为默认模型",
      { timeoutMs: 8000 },
    );
    expect(
      resolveModel(await readProfiles(), profileId)?.model.modelName,
      "对话归属没有跟着新默认模型走",
    ).to.equal("fake-beta");

    // 4. 编辑模型详情：配置只读摘要 + 生成参数开关，保存只落当前模型。
    rowAction(betaRow(), "edit").click();
    await until(
      () =>
        profileSlot().querySelector<HTMLElement>(".zah-profile-summary")
          ?.hidden === false,
      "进入模型详情",
      { timeoutMs: 8000 },
    );
    const detail =
      modelsSlot().querySelector<HTMLElement>(".zah-model-detail")!;
    const genToggle = detail.querySelector<HTMLInputElement>(
      '[data-gen-send="temperature"]',
    )!;
    genToggle.checked = true;
    genToggle.dispatchEvent(new win.Event("change", { bubbles: true }));
    setValue(
      detail.querySelector<HTMLInputElement>('[data-gen-value="temperature"]')!,
      "0.3",
    );
    button(detail, "保存模型").click();
    await until(
      async () =>
        modelsOf(await readProfiles(), profileId).find(
          (model) => model.modelName === "fake-beta",
        )?.generationParams?.temperature === 0.3,
      "模型生成参数落盘",
      { timeoutMs: 8000 },
    );
    const storedModels = modelsOf(await readProfiles(), profileId);
    expect(
      storedModels.find((model) => model.modelName === "fake-alpha")
        ?.generationParams,
      "保存一个模型的生成参数污染了另一个模型",
    ).to.equal(undefined);

    // 5. 测试默认模型：请求体只用已保存配置、默认模型与启用的参数。
    server.requests.length = 0;
    rowAction(defaultRow()!, "test").click();
    await until(
      () => server.requests.some((request) => request.path === CHAT_PATH),
      "测试发出对话请求",
      { timeoutMs: 8000 },
    );
    await until(
      () => /测试(通过|失败)/.test(modelsSlot().textContent ?? ""),
      "默认模型测试反馈",
      { timeoutMs: 8000 },
    );
    expect(
      (modelsSlot().textContent ?? "").slice(-120),
      "测试反馈不是测试通过",
    ).to.contain("测试通过");
    const chatRequest = server.requests.find(
      (request) => request.path === CHAT_PATH,
    );
    expect(chatRequest, "测试没有发出对话请求").to.exist;
    const chatBody = JSON.parse(chatRequest!.body);
    expect(chatBody.model, "测试没有用默认模型").to.equal("fake-beta");
    expect(chatBody.temperature, "测试没有带上启用的生成参数").to.equal(0.3);
    expect(chatBody.top_p, "未启用的生成参数进入了请求体").to.equal(undefined);

    // 6. 移除立即生效并可撤销。
    const alphaRow = () =>
      addedRows().find((row) => (row.textContent ?? "").includes("Alpha"))!;
    rowAction(alphaRow(), "remove").click();
    await until(
      async () => modelsOf(await readProfiles(), profileId).length === 1,
      "移除落盘",
      { timeoutMs: 8000 },
    );
    expect(modelsSlot().textContent, "移除后没有说明对话回退后果").to.contain(
      "已移除",
    );
    button(modelsSlot(), "撤销").click();
    await until(
      async () => modelsOf(await readProfiles(), profileId).length === 2,
      "撤销恢复模型",
      { timeoutMs: 8000 },
    );

    // 7. 删除配置要确认，确认后回到普通空态。
    button(profileSlot(), "删除这个配置…").click();
    const dialog = () => doc.querySelector<HTMLElement>('[role="dialog"]');
    await until(() => dialog() !== null, "删除配置的确认层出现", {
      timeoutMs: 8000,
    });
    expect(dialog()!.textContent, "确认层没有说明模型会被移除").to.contain(
      "个模型会一起移除",
    );
    expect(
      dialog()!.textContent,
      "删除最后一个配置时对话后果说明不准确",
    ).to.contain("新建有效配置前不能继续提问");
    dialog()!
      .querySelector<HTMLButtonElement>('[data-choice="confirm"]')!
      .click();
    await until(
      async () => (await readProfiles()).profiles.length === 0,
      "删除配置落盘",
      { timeoutMs: 8000 },
    );
    expect(
      profileSelect(profileSlot()).options[0].textContent,
      "删除后没有回到普通空态表单",
    ).to.contain("新建供应商配置（未保存）");
    expect(addedRows(), "空态仍渲染模型").to.have.lengthOf(0);
    expect(modelRows(), "空态仍渲染模型清单").to.have.lengthOf(0);

    // 8. 单页回归：无步骤、无引导、无营销卡片，标题只有供应商配置与模型。
    const text = doc.documentElement!.textContent ?? "";
    expect(text, "偏好面板仍有步骤编号").to.not.match(/[①②③④]/);
    for (const banned of ["首次使用", "完成引导", "推荐值", "立即升级"]) {
      expect(text, `偏好面板仍有「${banned}」文案`).to.not.contain(banned);
    }
    // 偏好面板标题只剩「模型」：供应商配置行自己带标签，不再叠一个同名小标题。
    expect(
      Array.from<HTMLElement>(doc.querySelectorAll(".zah-pref-heading")).map(
        (heading) => (heading.textContent ?? "").trim(),
      ),
      "偏好面板标题不再是单一的模型小标题",
    ).to.deep.equal(["模型"]);
    expect(
      selectors(profileSlot()).length,
      "供应商配置区下拉数量不对（多出第二个默认选择器或步骤控件）",
    ).to.equal(2);
  });
});
