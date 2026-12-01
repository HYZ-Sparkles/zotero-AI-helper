// Seam 2b：在真实偏好面板窗口（Zotero.PreferencePanes 注册的 pane）里走完整模型配置路径，
// 再回到侧边栏验证模型切换。假 OpenAI 兼容服务走回环 socket，不访问外网。
import { conversationFilePath } from "../../src/modules/conversation/store";
import { decryptKey } from "../../src/modules/profiles/secrets";
import {
  emptyProfilesDocument,
  modelsOf,
} from "../../src/modules/profiles/schema";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import type { PanelHandle } from "../../src/modules/ui/panel";
import { mountPanel } from "../../src/modules/ui/panel";

const TEST_KEY = "sk-seam2-seam2-test-key";
const FAKE_PORT = 18787;
const FAKE_BASE_URL = `http://127.0.0.1:${FAKE_PORT}/v1`;
const PROFILE_NAME = "真实面板假接口";
const CHAT_PATH = "/v1/chat/completions";
const MODELS_PATH = "/v1/models";

const REMOTE_MODELS = [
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
      return JSON.stringify({ object: "list", data: REMOTE_MODELS });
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
        shutdown();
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

async function until(
  check: () => boolean | Promise<boolean>,
  message: string,
): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error(`等待超时：${message}`);
    }
    await Zotero.Promise.delay(20);
  }
}

function buttons(root: ParentNode, text: string): HTMLButtonElement[] {
  return Array.from(root.querySelectorAll("button")).filter(
    (button) => (button.textContent ?? "").trim() === text,
  );
}

function button(root: ParentNode, text: string): HTMLButtonElement {
  const found = buttons(root, text)[0];
  expect(found, `缺少「${text}」按钮`).to.exist;
  return found;
}

function selectors(root: ParentNode): HTMLSelectElement[] {
  return Array.from(root.querySelectorAll("select"));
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

function endpointInput(root: ParentNode): HTMLInputElement {
  const found = Array.from(
    root.querySelectorAll<HTMLInputElement>("input[type=text]"),
  ).find((input) => (input.placeholder ?? "").includes("https://"));
  expect(found, "连接区缺少接口地址输入框").to.exist;
  return found!;
}

function nameInput(root: ParentNode): HTMLInputElement {
  const found = Array.from(
    root.querySelectorAll<HTMLInputElement>("input[type=text]"),
  ).find((input) => (input.placeholder ?? "").includes("Magpie"));
  expect(found, "连接区缺少名称输入框").to.exist;
  return found!;
}

function extraParamsInput(root: ParentNode): HTMLTextAreaElement {
  const found = Array.from(
    root.querySelectorAll<HTMLTextAreaElement>("textarea"),
  ).find((area) => (area.placeholder ?? "").includes("公共参数"));
  expect(found, "连接区缺少接口公共参数输入框").to.exist;
  return found!;
}

function endpointSelect(root: ParentNode): HTMLSelectElement {
  const found = selectors(root).find((select) =>
    Array.from(select.options).some((option) => option.value === "__custom__"),
  );
  expect(found, "连接区缺少接口预设下拉").to.exist;
  return found;
}

function profileSelect(root: ParentNode): HTMLSelectElement {
  const found = selectors(root)[0];
  expect(found, "连接区缺少供应商配置下拉").to.exist;
  return found;
}

/** 保存栏只在新建或有未保存修改时出现；已保存且未改动时整个隐藏。 */
function saveBar(root: ParentNode): HTMLElement {
  const found = root.querySelector<HTMLElement>(".zah-save-bar");
  expect(found, "连接区缺少保存栏").to.exist;
  return found!;
}

function fieldError(root: ParentNode, label: string): HTMLElement | undefined {
  const field = Array.from(
    root.querySelectorAll<HTMLElement>(".zah-pref-field"),
  )
    .concat(
      Array.from(root.querySelectorAll<HTMLElement>(".zah-connection-field")),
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

describe("真实偏好面板窗口里的模型配置（Seam 2b）", function () {
  this.timeout(60000);

  let win: any;
  let doc: Document;
  let paneId = "";
  let server: FakeServer;
  let original: Awaited<ReturnType<typeof readProfiles>>;
  let originalLastProfileId = "";
  let hadAddonGlobal = false;
  let profileId = "";
  let handle: PanelHandle | null = null;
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

  const connectionSlot = () => doc.getElementById("zah-connection-slot")!;
  const advancedSlot = () => doc.getElementById("zah-advanced-slot")!;
  const modelsSlot = () => doc.getElementById("zah-models-slot")!;
  const diagnosticsStatus = () =>
    doc.getElementById("zah-diagnostics-status")?.textContent ?? "";
  const connectionStatus = () =>
    doc.querySelector("#zah-connection-slot .zah-pref-status")?.textContent ??
    "";
  const modelRows = () =>
    Array.from(modelsSlot().querySelectorAll(".zah-model-row"));
  const modelBoxes = () =>
    Array.from(
      modelsSlot().querySelectorAll<HTMLInputElement>("input[type=checkbox]"),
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
    );
    doc = win.document;
    await until(
      () => (connectionSlot()?.children.length ?? 0) >= 5,
      "面板挂载配置表单",
    );
    // 配置下拉的 option 只在 readProfiles() 解析完后的 refreshSelectors() 里建，
    // 比控件骨架晚一步。
    await until(
      () => (selectors(connectionSlot())[0]?.options.length ?? 0) > 0,
      "配置下拉异步填充",
    );
  }

  async function closePane(): Promise<void> {
    trySilently(() => win?.close());
    // window.closed 在 close() 当刻就变 true，但窗口还在卸载；不复用正在关闭的窗口
    await until(() => !win || win.closed === true, "偏好面板窗口关闭");
    await until(
      () => !Services.wm.getMostRecentWindow("zotero:pref"),
      "偏好面板窗口从窗口管理器移除",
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
    paneId = pane!.id;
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
    Array.from(profileSelect(connectionSlot()).options).some((option) =>
      (option.textContent ?? "").includes("新建供应商配置（未保存）"),
    );

  const startCreate = async () => {
    if (!tempOptionShown()) {
      button(doc, "新建供应商配置").click();
    }
    await until(tempOptionShown, "进入新建态");
    await until(
      () => saveBar(connectionSlot()).hidden === false,
      "进入新建后出现保存栏",
    );
  };

  /** 保存栏的「已保存」短暂提示会保留 2s，断言隐藏前先等它收起。 */
  const untilSaveBarHidden = () =>
    until(() => saveBar(connectionSlot()).hidden === true, "保存栏已收起");

  it("单页无编号无引导：无 ①②③④ 标题、无清空全部对话，空配置直接是普通新建表单", async function () {
    const text = doc.documentElement.textContent ?? "";
    expect(text, "面板仍有步骤编号").to.not.match(/[①②③④]/);
    expect(text, "面板仍有「已按读文献场景预填推荐值」引导文案").to.not.contain(
      "预填推荐值",
    );
    expect(
      doc.getElementById("zah-clear-conversations"),
      "面板仍有清空全部对话入口",
    ).to.not.exist;
    expect(
      doc.documentElement.textContent ?? "",
      "面板文案仍出现清空全部对话",
    ).to.not.contain("清空全部对话");

    // 空配置：没有进度恢复、没有强制测试门槛，直接就是可填写的新建表单。
    const select = profileSelect(connectionSlot());
    expect(
      select.options[0].textContent,
      "空配置没有直接进入新建表单",
    ).to.contain("新建供应商配置（未保存）");
    expect(saveBar(connectionSlot()).hidden, "新建态应显示保存栏").to.equal(
      false,
    );
    expect(
      doc.querySelector<HTMLButtonElement>(
        "#zah-connection-slot .zah-pref-save",
      )?.textContent,
      "新建态保存按钮文案不对",
    ).to.contain("创建供应商配置");
    expect(nameInput(connectionSlot()).value).to.equal("");
    expect(
      endpointInput(connectionSlot()).hidden,
      "接口地址应常驻可见",
    ).to.equal(false);
    expect(
      endpointSelect(connectionSlot()).hidden,
      "接口预设应常驻可见",
    ).to.equal(false);
    expect(
      (await readProfiles()).profiles.length,
      "未经保存不应产生空配置",
    ).to.equal(0);
  });

  it("新建只进内存：填表不落盘，首个有效保存才写盘并自动拉取一次", async function () {
    await startCreate();
    expect(
      profileSelect(connectionSlot()).options[0].textContent,
      "新建态顶部下拉应标出未保存",
    ).to.contain("新建供应商配置（未保存）");

    setValue(endpointInput(connectionSlot()), FAKE_BASE_URL);
    setValue(nameInput(connectionSlot()), PROFILE_NAME);
    const key = connectionSlot().querySelector<HTMLInputElement>(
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
      "#zah-connection-slot .zah-pref-save",
    )!;
    expect(save.disabled, "填完必填项后保存仍不可用").to.equal(false);
    expect(save.textContent, "新建态保存按钮文案").to.contain("创建供应商配置");
    save.click();

    await until(
      () => server.requests.some((request) => request.path === MODELS_PATH),
      "保存后自动发出模型拉取请求",
    );
    await until(
      () => modelRows().length === REMOTE_MODELS.length,
      "模型清单渲染",
    );
    await until(
      () => diagnosticsStatus().includes("拉取到"),
      "模型拉取结果反馈",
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
      "面板保存的密钥解不回测试值",
    ).to.equal(TEST_KEY);
    expect(
      profileSelect(connectionSlot()).value,
      "保存后顶部下拉选中新配置",
    ).to.equal(profileId);
    expect(modelRows().length).to.equal(REMOTE_MODELS.length);
    expect(modelBoxes().every((box) => box.checked === false)).to.equal(true);
  });

  it("无效输入留在原页并在字段就近报错，取消后丢弃草稿", async function () {
    const profilesBefore = (await readProfiles()).profiles.length;
    const savedName = nameInput(connectionSlot()).value;
    const savedAddress = endpointInput(connectionSlot()).value;
    await startCreate();
    setValue(endpointInput(connectionSlot()), "api.example.com/v1");
    setValue(nameInput(connectionSlot()), "坏地址配置");
    const save = doc.querySelector<HTMLButtonElement>(
      "#zah-connection-slot .zah-pref-save",
    )!;
    save.click();
    await until(
      () => fieldValue(connectionSlot(), "接口地址").length > 0,
      "接口地址就近报错",
    );
    expect(fieldValue(connectionSlot(), "接口地址")).to.contain("http");
    expect(
      fieldValue(connectionSlot(), "密钥"),
      "新建未填密钥应就近报错",
    ).to.contain("密钥");
    expect((await readProfiles()).profiles.length, "无效保存不应落盘").to.equal(
      profilesBefore,
    );
    expect(
      endpointInput(connectionSlot()).dataset.invalid,
      "地址输入框应标为无效",
    ).to.equal("true");
    expect(
      profileSelect(connectionSlot()).options[0].textContent,
      "无效保存后仍留在新建页",
    ).to.contain("新建供应商配置（未保存）");

    // 取消新建：回到上次已保存的工作区，错误与草稿都清掉。
    button(connectionSlot(), "取消").click();
    await until(
      () => saveBar(connectionSlot()).hidden === true,
      "取消新建后保存栏隐藏",
    );
    expect(endpointInput(connectionSlot()).value).to.equal(savedAddress);
    expect(nameInput(connectionSlot()).value).to.equal(savedName);
    expect(fieldValue(connectionSlot(), "接口地址")).to.equal("");
    expect(
      endpointInput(connectionSlot()).dataset.invalid,
      "取消后无效标记应清除",
    ).to.equal(undefined);
  });

  it("勾选模型并添加后模型下拉出现可选项", async function () {
    for (const id of ["fake-alpha", "fake-beta"]) {
      const box = modelBoxes().find((candidate) => candidate.value === id);
      expect(box, `模型清单缺少 ${id} 勾选项`).to.exist;
      box!.checked = true;
      box!.dispatchEvent(new win.Event("change", { bubbles: true }));
    }
    button(modelsSlot(), "添加勾选的模型").click();

    await until(
      () => diagnosticsStatus().includes("已添加"),
      "添加模型的结果反馈",
    );
    expect(diagnosticsStatus()).to.contain("已添加 2 个模型");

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

    const modelSelect = selectors(advancedSlot())[0];
    expect(modelSelect, "高级设置区缺少默认模型下拉").to.exist;
    const labels = Array.from(modelSelect.options).map(
      (option) => option.textContent ?? "",
    );
    expect(labels.join("|"), "模型下拉没有出现刚添加的模型").to.contain(
      "Alpha",
    );
    expect(labels.join("|")).to.contain("Beta");

    const persistedDefault = models.find((model) => model.isDefault);
    expect(persistedDefault, "添加模型后落盘里没有默认模型").to.exist;
    expect(
      modelSelect.selectedIndex,
      "添加模型后默认模型下拉没有选中任何项",
    ).to.be.greaterThanOrEqual(0);
    expect(modelSelect.value, "默认模型下拉选中的不是落盘的默认模型").to.equal(
      persistedDefault!.id,
    );

    const modelNameInput = Array.from(
      advancedSlot().querySelectorAll<HTMLInputElement>("input[type=text]"),
    ).find((input) => (input.placeholder ?? "").includes("glm-4.6"));
    expect(modelNameInput, "高级设置区缺少接口模型名输入框").to.exist;
    expect(
      modelNameInput!.value,
      "默认模型下拉里的模型没有填进模型详情表单",
    ).to.equal(persistedDefault!.modelName);
  });

  it("没有手动新增模型入口：模型只能从拉取结果添加，详情表单只改当前模型", async function () {
    const before = modelsOf(await readProfiles(), profileId);
    expect(
      buttons(advancedSlot(), "新增模型"),
      "高级设置仍有新增模型按钮",
    ).to.have.lengthOf(0);
    const text = doc.documentElement.textContent ?? "";
    expect(text, "页面仍有手动新增模型入口").to.not.contain("新增模型");
    expect(text, "仍有手输模型名的兜底文案").to.not.contain("兜底");
    expect(text).to.not.contain("接口不支持 /models");

    // 详情表单改的是当前模型的显示名：保存后不新增模型条目。
    const modelSelect = selectors(advancedSlot())[0];
    const current = before.find((model) => model.id === modelSelect.value)!;
    const displayNameInput = Array.from(
      advancedSlot().querySelectorAll<HTMLInputElement>("input[type=text]"),
    ).find((input) => (input.placeholder ?? "").includes("侧边栏显示用"))!;
    expect(displayNameInput, "高级设置区缺少显示名输入框").to.exist;
    const renamed = `${current.displayName ?? current.modelName} 改名`;
    setValue(displayNameInput, renamed);
    server.requests.length = 0;
    await until(
      () => saveBar(connectionSlot()).hidden === false,
      "改模型详情后出现保存栏",
    );
    doc
      .querySelector<HTMLButtonElement>("#zah-connection-slot .zah-pref-save")!
      .click();

    await until(
      async () =>
        modelsOf(await readProfiles(), profileId).some(
          (model) => model.id === current.id && model.displayName === renamed,
        ),
      "显示名保存后落盘",
    );
    const after = modelsOf(await readProfiles(), profileId);
    expect(
      after.map((model) => model.modelName).sort(),
      "保存模型详情时多出了模型条目",
    ).to.deep.equal(before.map((model) => model.modelName).sort());
    expect(
      after.some((model) => !model.modelName.trim()),
      "落盘里出现空模型",
    ).to.equal(false);
    await Zotero.Promise.delay(100);
    expect(
      server.requests.filter((request) => request.path === MODELS_PATH),
      "只改模型详情不应触发模型拉取",
    ).to.have.lengthOf(0);

    // 还原现场：后面的用例按显示名断言模型菜单。
    await untilSaveBarHidden();
    setValue(displayNameInput, current.displayName ?? current.modelName);
    await until(
      () => saveBar(connectionSlot()).hidden === false,
      "改回显示名后出现保存栏",
    );
    doc
      .querySelector<HTMLButtonElement>("#zah-connection-slot .zah-pref-save")!
      .click();
    await until(
      async () =>
        modelsOf(await readProfiles(), profileId).some(
          (model) =>
            model.id === current.id &&
            model.displayName === current.displayName,
        ),
      "显示名改回落盘",
    );
  });

  it("选中模型设为默认后只有它被标记为默认", async function () {
    const modelSelect = selectors(advancedSlot())[0];
    const beta = Array.from(modelSelect.options).find((option) =>
      (option.textContent ?? "").includes("Beta"),
    );
    expect(beta, "模型下拉缺少 Beta").to.exist;
    setValue(modelSelect, beta!.value);
    button(advancedSlot(), "设为默认").click();

    await until(
      async () =>
        modelsOf(await readProfiles(), profileId).some(
          (model) =>
            model.modelName === "fake-beta" && model.isDefault === true,
        ),
      "Beta 落盘为默认模型",
    );
    const models = modelsOf(await readProfiles(), profileId);
    expect(
      models.filter((model) => model.isDefault).map((model) => model.modelName),
      "默认模型标记不唯一或落错",
    ).to.deep.equal(["fake-beta"]);
    const labels = Array.from(selectors(advancedSlot())[0].options).map(
      (option) => option.textContent ?? "",
    );
    expect(labels.join("|"), "默认模型没有在下拉里标出").to.contain(
      "Beta（默认）",
    );
  });

  it("已有密钥只显示掩码与更换入口，更换时输入框为空，取消更换回到掩码", async function () {
    await untilSaveBarHidden();
    const mask = connectionSlot().querySelector<HTMLElement>(".zah-key-mask");
    expect(mask, "已有密钥缺少掩码").to.exist;
    expect(mask!.hidden, "已有密钥时掩码应可见").to.equal(false);
    expect(mask!.textContent).to.match(/^•+$/);
    const keyInput = connectionSlot().querySelector<HTMLInputElement>(
      "input[type=password]",
    )!;
    expect(keyInput.hidden, "已有密钥时输入框应隐藏").to.equal(true);
    expect(
      connectionSlot().textContent ?? "",
      "界面不应回显明文密钥",
    ).to.not.contain(TEST_KEY);
    expect(
      doc.documentElement.outerHTML,
      "DOM 属性里不应出现明文密钥",
    ).to.not.contain(TEST_KEY);

    button(connectionSlot(), "更换密钥").click();
    await until(() => keyInput.hidden === false, "点更换密钥后输入框出现");
    expect(keyInput.value, "更换时输入框应为空").to.equal("");
    expect(keyInput.placeholder).to.contain("新的密钥");
    expect(saveBar(connectionSlot()).hidden, "仅点更换未输入不算脏").to.equal(
      true,
    );

    button(connectionSlot(), "取消更换").click();
    await until(() => keyInput.hidden === true, "取消更换后回到掩码");
    expect(mask!.hidden).to.equal(false);
  });

  it("手改地址自动切自定义且预设与地址常驻可见；选预设填地址但不覆盖手改名称", async function () {
    const address = endpointInput(connectionSlot());
    const preset = endpointSelect(connectionSlot());
    expect(address.hidden, "地址应常驻可见").to.equal(false);
    expect(preset.hidden, "预设应常驻可见").to.equal(false);
    expect(address.value).to.equal(FAKE_BASE_URL);
    expect(preset.value, "非预设地址应显示自定义").to.equal("__custom__");

    const name = nameInput(connectionSlot());
    setValue(name, "手写名称");
    const kimi = Array.from(preset.options).find((option) =>
      (option.textContent ?? "").includes("Kimi"),
    )!;
    setValue(preset, kimi.value);
    expect(address.value, "选预设应填入地址").to.equal(kimi.value);
    expect(name.value, "已手改的名称不应被预设覆盖").to.equal("手写名称");
    expect(preset.value).to.equal(kimi.value);

    setValue(address, `${kimi.value}/proxy`);
    expect(preset.value, "手改地址应自动切为自定义").to.equal("__custom__");
    expect(
      fieldValue(connectionSlot(), "接口地址"),
      "手改地址后不应残留报错",
    ).to.equal("");

    // 取消：恢复上次已保存的名称、地址与预设。
    button(connectionSlot(), "取消").click();
    await until(
      () => saveBar(connectionSlot()).hidden === true,
      "取消后保存栏隐藏",
    );
    expect(nameInput(connectionSlot()).value).to.equal(PROFILE_NAME);
    expect(endpointInput(connectionSlot()).value).to.equal(FAKE_BASE_URL);
    expect(endpointSelect(connectionSlot()).value).to.equal("__custom__");
  });

  it("仅改名称或接口公共参数保存不拉取；改地址保存自动拉取一次", async function () {
    setValue(nameInput(connectionSlot()), "改名不拉取");
    server.requests.length = 0;
    await until(
      () => saveBar(connectionSlot()).hidden === false,
      "改名后出现保存栏",
    );
    doc
      .querySelector<HTMLButtonElement>("#zah-connection-slot .zah-pref-save")!
      .click();
    await until(
      async () => (await readProfiles()).profiles[0].name === "改名不拉取",
      "改名落盘",
    );
    await Zotero.Promise.delay(150);
    expect(
      server.requests.filter((request) => request.path === MODELS_PATH),
      "仅改名称不应触发拉取",
    ).to.have.lengthOf(0);

    setValue(extraParamsInput(connectionSlot()), '{"x":1}');
    server.requests.length = 0;
    await until(
      () => saveBar(connectionSlot()).hidden === false,
      "改公共参数后出现保存栏",
    );
    doc
      .querySelector<HTMLButtonElement>("#zah-connection-slot .zah-pref-save")!
      .click();
    await until(
      async () =>
        JSON.stringify((await readProfiles()).profiles[0].extraParams) ===
        '{"x":1}',
      "公共参数落盘",
    );
    await Zotero.Promise.delay(150);
    expect(
      server.requests.filter((request) => request.path === MODELS_PATH),
      "仅改公共参数不应触发拉取",
    ).to.have.lengthOf(0);

    setValue(endpointInput(connectionSlot()), `${FAKE_BASE_URL}/v2`);
    server.requests.length = 0;
    await until(
      () => saveBar(connectionSlot()).hidden === false,
      "改地址后出现保存栏",
    );
    doc
      .querySelector<HTMLButtonElement>("#zah-connection-slot .zah-pref-save")!
      .click();
    await until(
      () => server.requests.some((request) => request.path === "/v1/v2/models"),
      "改地址保存后自动拉取",
    );
    await until(
      () => saveBar(connectionSlot()).hidden === true,
      "保存后保存栏隐藏",
    );
    expect(
      server.requests.filter((request) => request.path === "/v1/v2/models")
        .length,
      "改地址保存后没有自动拉取",
    ).to.be.greaterThan(0);
    expect(endpointInput(connectionSlot()).value).to.equal(
      `${FAKE_BASE_URL}/v2`,
    );

    // 还原现场：后续用例按原地址与名称断言。
    setValue(endpointInput(connectionSlot()), FAKE_BASE_URL);
    setValue(nameInput(connectionSlot()), PROFILE_NAME);
    setValue(extraParamsInput(connectionSlot()), "");
    server.requests.length = 0;
    await until(
      () => saveBar(connectionSlot()).hidden === false,
      "还原修改后出现保存栏",
    );
    doc
      .querySelector<HTMLButtonElement>("#zah-connection-slot .zah-pref-save")!
      .click();
    await until(
      async () => (await readProfiles()).profiles[0].baseURL === FAKE_BASE_URL,
      "地址还原落盘",
    );
    await until(
      () =>
        server.requests.filter((request) => request.path === MODELS_PATH)
          .length >= 1,
      "还原地址后自动拉取",
    );
    await until(
      () => saveBar(connectionSlot()).hidden === true,
      "还原后保存栏隐藏",
    );
  });

  it("关闭并重开面板后读回配置、密钥与模型", async function () {
    await closePane();
    await openPane();

    await until(
      () =>
        Array.from(profileSelect(connectionSlot()).options).some(
          (option) => (option.textContent ?? "") === PROFILE_NAME,
        ),
      "重开后配置下拉读回名称",
    );
    expect(profileSelect(connectionSlot()).value).to.equal(profileId);
    expect(
      saveBar(connectionSlot()).hidden,
      "重开后无改动不显示保存栏",
    ).to.equal(true);

    expect(
      nameInput(connectionSlot()).value,
      "重开后配置名称没填回表单",
    ).to.equal(PROFILE_NAME);
    expect(
      endpointInput(connectionSlot()).value,
      "重开后接口地址没填回表单",
    ).to.equal(FAKE_BASE_URL);
    expect(
      extraParamsInput(connectionSlot()).value,
      "重开后公共参数没填回表单",
    ).to.equal("");

    // 密钥状态是异步解密后才写上的，等它出现再断言
    const keyStatus = () =>
      connectionSlot()
        .querySelector(".zah-pref-hint[role=status]")
        ?.textContent?.trim() ?? "";
    await until(() => keyStatus() !== "", "重开后密钥状态文案就绪");
    expect(
      ["密钥已加密保存", "密钥以明文保存（系统密钥库不可用）"],
      "重开后密钥状态文案不对",
    ).to.include(keyStatus());
    expect(
      connectionSlot().querySelector<HTMLInputElement>("input[type=password]")
        ?.hidden,
      "重开后已有密钥仍应只显示掩码",
    ).to.equal(true);

    const labels = Array.from(selectors(advancedSlot())[0].options).map(
      (option) => option.textContent ?? "",
    );
    expect(labels.join("|"), "重开后模型下拉丢了模型").to.contain("Alpha");
    expect(labels.join("|"), "重开后默认模型标记丢了").to.contain(
      "Beta（默认）",
    );
    const reopenedSelect = selectors(advancedSlot())[0];
    expect(
      reopenedSelect.selectedIndex,
      "重开后默认模型下拉没有选中默认模型",
    ).to.be.greaterThanOrEqual(0);
    expect(
      reopenedSelect.options[reopenedSelect.selectedIndex].textContent,
    ).to.contain("Beta（默认）");
  });

  it("侧边栏模型菜单能切到面板里添加的模型", async function () {
    const mainWin: any = Zotero.getMainWindow();
    const mainDoc: Document = mainWin.document;
    conversationKey = `ZAHWIN${Date.now().toString(36).toUpperCase()}`;
    const host = mainDoc.createElement("div");
    host.className = "zah-panel";
    host.style.cssText =
      "position:fixed;top:0;left:-2000px;width:372px;height:600px;";
    const wrap = mainDoc.createElement("div");
    wrap.className = "zah-thread-wrap";
    const thread = mainDoc.createElement("div");
    thread.className = "zah-thread";
    thread.setAttribute("data-zah", "thread");
    const composer = mainDoc.createElement("div");
    composer.className = "zah-composer";
    composer.setAttribute("data-zah", "composer");
    wrap.append(thread);
    host.append(wrap, composer);
    mainDoc.documentElement.append(host);
    panelBody = host;

    handle = await mountPanel({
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

    const items = Array.from(
      mainDoc.querySelectorAll<HTMLElement>(".zah-model-menu .zah-menu-item"),
    );
    expect(items.length, "模型菜单没有列出面板里添加的模型").to.equal(2);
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
    );
    expect(modelButton!.textContent).to.contain(PROFILE_NAME);

    modelButton!.click();
    const reopened = Array.from(
      mainDoc.querySelectorAll<HTMLElement>(".zah-model-menu .zah-menu-item"),
    );
    expect(
      reopened
        .filter((item) => item.getAttribute("aria-selected") === "true")
        .map((item) => item.textContent),
      "切换后菜单没有把 Alpha 标记为当前模型",
    ).to.deep.equal(["Alpha"]);
    reopened[0].click();
  });

  it("反复开关面板不累积 DOM 与挂载实例", async function () {
    const sample = async () => {
      const counts = {
        nodes: doc.querySelectorAll("*").length,
        textareas: doc.querySelectorAll("textarea").length,
        pickers: doc.querySelectorAll("#zah-model-picker").length,
        selects: selectors(connectionSlot()).length,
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
      expect(round, "开关面板后 pane 里的挂载实例累积").to.deep.equal(first);
    }
    expect(first.pickers, "模型清单容器重复").to.equal(1);
    expect(first.textareas, "textarea 数量异常").to.equal(2);
  });

  it("浏览接口预设选项时下拉不被摘出文档，地址输入框常驻", function () {
    const endpoint = endpointSelect(connectionSlot());
    const address = endpointInput(connectionSlot());
    expect(endpoint.isConnected, "预设下拉初始就不在文档里").to.equal(true);
    expect(address.isConnected, "地址输入框初始就不在文档里").to.equal(true);
    const nodes = elementSnapshot(connectionSlot());
    for (const option of Array.from(endpoint.options)) {
      endpoint.value = option.value;
      endpoint.dispatchEvent(new win.Event("change", { bubbles: true }));
      expect(
        endpoint.isConnected,
        `浏览预设「${option.textContent}」时预设下拉被摘出文档`,
      ).to.equal(true);
      expect(
        sameElements(nodes, elementSnapshot(connectionSlot())),
        `浏览预设「${option.textContent}」时连接区控件树被重建`,
      ).to.equal(true);
      expect(
        address.hidden,
        `浏览预设「${option.textContent}」时地址输入框被隐藏`,
      ).to.equal(false);
      expect(
        address.disabled,
        `浏览预设「${option.textContent}」时地址输入框被禁用`,
      ).to.equal(false);
    }
    button(connectionSlot(), "取消").click();
  });

  it("悬停接口地址下拉不处于过渡中，原生下拉不会逐帧重建选项", async function () {
    const endpoint = endpointSelect(connectionSlot());
    // 只观察悬停本身：先等挂载期的样式过渡结束
    await until(
      () => endpoint.getAnimations().length === 0,
      "接口地址下拉挂载期过渡结束",
    );
    const utils = (win as any).windowUtils;
    expect(utils, "宿主窗口没有 windowUtils").to.exist;
    // CI 的 Zotero beta 部分构建缺 sendMouseEvent（宿主差异，非插件 API）：
    // 能力检测后跳过，宿主机制证据由 scripts/seam2/prefs-hover-probe.mjs 与人工观感承载。
    if (typeof utils.sendMouseEvent !== "function") {
      this.skip();
    }
    const rect = endpoint.getBoundingClientRect();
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
    await until(() => endpoint.matches(":hover"), "合成指针落到接口地址下拉上");
    const running: string[] = [];
    for (let i = 0; i < 12; i++) {
      for (const animation of endpoint.getAnimations()) {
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
    setValue(nameInput(connectionSlot()), "第二个配置");
    setValue(endpointInput(connectionSlot()), "https://second.example.com/v1");
    const key = connectionSlot().querySelector<HTMLInputElement>(
      "input[type=password]",
    )!;
    setValue(key!, "second-key");
    server.requests.length = 0;
    doc
      .querySelector<HTMLButtonElement>("#zah-connection-slot .zah-pref-save")!
      .click();
    await until(
      async () => (await readProfiles()).profiles.length === 2,
      "第二个配置落盘",
    );
    const extraId = profileSelect(connectionSlot()).value;
    expect(extraId, "新建保存后没有选中新配置").to.not.equal(profileId);

    const select = profileSelect(connectionSlot());
    const nodes = elementSnapshot(connectionSlot());
    setValue(select, profileId);
    expect(
      sameElements(nodes, elementSnapshot(connectionSlot())),
      "切换配置时连接区控件树被重建",
    ).to.equal(true);
    expect(
      profileSelect(connectionSlot()).value,
      "切换配置后选中的不是目标配置",
    ).to.equal(profileId);
    expect(
      nameInput(connectionSlot()).value,
      "切换后名称没有回到已保存值",
    ).to.equal(PROFILE_NAME);
    // 上一步保存留下的「已保存」提示要占 2s，等它收起再看保存栏；有未保存改动时它不会收起。
    await untilSaveBarHidden();
    expect(
      saveBar(connectionSlot()).hidden,
      "切换到已保存配置后不应显示保存栏",
    ).to.equal(true);

    const modelSelect = selectors(advancedSlot())[0];
    const labels = Array.from(modelSelect.options).map(
      (option) => option.textContent ?? "",
    );
    expect(labels.join("|"), "切换配置后模型下拉没有跟着切换").to.contain(
      "Alpha",
    );
    expect(
      modelSelect.options[modelSelect.selectedIndex].textContent,
      "切换配置后选中的不是落盘默认模型",
    ).to.contain("Beta（默认）");

    setValue(select, extraId);
    await until(
      () => profileSelect(connectionSlot()).value === extraId,
      "选中多建的配置",
    );
    expect(
      nameInput(connectionSlot()).value,
      "切到第二个配置后名称不对",
    ).to.equal("第二个配置");
    button(doc, "删除配置").click();
    await until(
      async () => (await readProfiles()).profiles.length === 1,
      "删除多建的配置",
    );
    expect(
      profileSelect(connectionSlot()).value,
      "删除后没有回退到唯一配置",
    ).to.equal(profileId);
  });

  it("新建态取消后恢复原工作区：模型、选择、反馈与撤销状态回到上次已保存", async function () {
    // 预置：在原配置里勾选一个模型并翻页，制造「选择」与「反馈」状态。
    const before = modelsOf(await readProfiles(), profileId);
    expect(before.length, "预置模型数量").to.be.greaterThan(0);

    await startCreate();
    expect(modelRows().length, "新建态不应继承旧配置的模型清单").to.equal(0);
    setValue(nameInput(connectionSlot()), "会被放弃的草稿");
    setValue(endpointInput(connectionSlot()), "https://discard.example.com/v1");

    button(connectionSlot(), "取消").click();
    await until(
      () => saveBar(connectionSlot()).hidden === true,
      "取消新建后保存栏隐藏",
    );
    expect(
      profileSelect(connectionSlot()).value,
      "取消新建后回到原配置",
    ).to.equal(profileId);
    expect(nameInput(connectionSlot()).value).to.equal(PROFILE_NAME);
    expect(endpointInput(connectionSlot()).value).to.equal(FAKE_BASE_URL);
    expect(fieldValue(connectionSlot(), "名称"), "取消后不应残留报错").to.equal(
      "",
    );
    const modelSelect = selectors(advancedSlot())[0];
    expect(
      Array.from(modelSelect.options)
        .map((o) => o.textContent ?? "")
        .join("|"),
      "取消新建后模型下拉应恢复",
    ).to.contain("Alpha");
    expect((await readProfiles()).profiles.length, "取消新建不应落盘").to.equal(
      1,
    );
  });
});
