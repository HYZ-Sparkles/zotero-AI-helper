// Seam 2b：在真实偏好面板窗口（Zotero.PreferencePanes 注册的 pane）里走完整模型配置路径，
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
  const modelsSlot = () => doc.getElementById("zah-models-slot")!;
  const diagnosticsStatus = () =>
    doc.getElementById("zah-diagnostics-status")?.textContent ?? "";
  const connectionStatus = () =>
    doc.querySelector("#zah-connection-slot .zah-pref-status")?.textContent ??
    "";
  const modelRows = () =>
    Array.from(modelsSlot().querySelectorAll(".zah-model-row"));
  const addedRows = () =>
    Array.from(
      modelsSlot().querySelectorAll<HTMLElement>(".zah-model-added-row"),
    );
  /** 按「默认」徽标认默认行：「设为默认」按钮文案也含默认两字。 */
  const defaultRow = () =>
    addedRows().find((row) =>
      Array.from(row.querySelectorAll(".zah-badge")).some(
        (badge) => (badge.textContent ?? "").trim() === "默认",
      ),
    );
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

  it("勾选模型并添加后已添加视图列出模型，首个自动成为默认，没有第二个默认选择器", async function () {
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
    expect(
      Array.from(marked!.querySelectorAll("button")).map((candidate) =>
        (candidate.textContent ?? "").trim(),
      ),
      "默认模型行的操作不对",
    ).to.include("测试");
  });

  it("模型详情只改当前模型：保存后不新增条目、不触发拉取，配置表单同时只读", async function () {
    const before = modelsOf(await readProfiles(), profileId);
    expect(
      buttons(doc.documentElement, "新增模型"),
      "页面仍有新增模型按钮",
    ).to.have.lengthOf(0);
    const text = doc.documentElement.textContent ?? "";
    expect(text, "页面仍有手动新增模型入口").to.not.contain("新增模型");
    expect(text, "仍有手输模型名的兜底文案").to.not.contain("兜底");
    expect(text).to.not.contain("接口不支持 /models");

    const current = before.find((model) => model.isDefault)!;
    const row = addedRows().find((candidate) =>
      (candidate.textContent ?? "").includes(
        current.displayName ?? current.modelName,
      ),
    )!;
    expect(row, "已添加视图缺少默认模型行").to.exist;
    button(row, "编辑").click();

    const detail = modelsSlot().querySelector<HTMLElement>(".zah-model-detail");
    expect(detail, "点编辑没有进入模型详情").to.exist;

    // 配置编辑器与详情互斥：字段隐藏，只剩只读摘要，没有配置保存栏。
    expect(
      nameInput(connectionSlot()).closest<HTMLElement>(".zah-pref-field")!
        .hidden,
      "进详情后名称仍可编辑",
    ).to.equal(true);
    expect(
      endpointInput(connectionSlot()).closest<HTMLElement>(".zah-pref-field")!
        .hidden,
      "进详情后接口地址仍可编辑",
    ).to.equal(true);
    expect(
      extraParamsInput(connectionSlot()).closest<HTMLElement>(
        ".zah-pref-field",
      )!.hidden,
      "进详情后接口公共参数仍可编辑",
    ).to.equal(true);
    const summary = connectionSlot().querySelector<HTMLElement>(
      ".zah-config-summary",
    );
    expect(summary, "进详情后没有只读摘要").to.exist;
    expect(summary!.hidden, "只读摘要没有显示").to.equal(false);
    expect(summary!.textContent).to.contain(PROFILE_NAME);
    expect(summary!.textContent).to.contain(FAKE_BASE_URL);
    expect(summary!.textContent).to.contain("••••");
    expect(summary!.textContent).to.contain("正在编辑模型详情");
    expect(saveBar(connectionSlot()).hidden, "详情态仍显示配置保存栏").to.equal(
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
    );
    expect(
      nameInput(connectionSlot()).closest<HTMLElement>(".zah-pref-field")!
        .hidden,
      "返回后名称仍锁定",
    ).to.equal(false);
    expect(
      connectionSlot().querySelector<HTMLElement>(".zah-config-summary")!
        .hidden,
      "返回后只读摘要仍显示",
    ).to.equal(true);

    // 还原现场：后面的用例按显示名断言模型菜单。
    const renamedRow = addedRows().find((candidate) =>
      (candidate.textContent ?? "").includes(renamed),
    )!;
    button(renamedRow, "编辑").click();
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
    );
    expect(
      modelsOf(await readProfiles(), profileId).find(
        (model) => model.id === current.id,
      )!.generationParams,
      "还原现场时没有把生成参数改回未启用",
    ).to.equal(undefined);
  });

  it("在已添加行设为默认后只有它被标记为默认，侧边栏解析到新默认", async function () {
    expect(
      selectors(modelsSlot()),
      "模型区仍有第二个默认模型选择器",
    ).to.have.lengthOf(0);
    const betaRow = addedRows().find((row) =>
      (row.textContent ?? "").includes("Beta"),
    )!;
    expect(betaRow, "已添加视图缺少 Beta 行").to.exist;
    button(betaRow, "设为默认").click();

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
    const marked = defaultRow();
    expect(marked, "已添加行没有把新默认标出来").to.exist;
    expect(marked!.textContent, "新默认不是 Beta").to.contain("Beta");
    expect(
      Array.from(marked!.querySelectorAll("button")).map((candidate) =>
        (candidate.textContent ?? "").trim(),
      ),
      "新默认行没有测试动作",
    ).to.include("测试");
    // 侧边栏按落盘解析默认模型：设默认后立刻生效。
    expect(
      resolveModel(await readProfiles(), profileId)?.model.modelName,
      "侧边栏没有用新默认模型",
    ).to.equal("fake-beta");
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
    expect(first.textareas, "textarea 数量异常").to.equal(1);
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
    button(addedRows()[0], "编辑").click();
    expect(
      modelsSlot().querySelector(".zah-model-detail"),
      "点编辑没有进入模型详情",
    ).to.exist;
    setValue(select, extraId);
    await until(
      () => profileSelect(connectionSlot()).value === extraId,
      "选中多建的配置",
    );
    expect(
      modelsSlot().querySelector(".zah-model-detail"),
      "切配置后详情没有收起",
    ).to.not.exist;
    expect(
      nameInput(connectionSlot()).closest<HTMLElement>(".zah-pref-field")!
        .hidden,
      "切配置后配置表单仍被详情锁定",
    ).to.equal(false);
    expect(
      nameInput(connectionSlot()).value,
      "切到第二个配置后名称不对",
    ).to.equal("第二个配置");

    // 删除配置先出确认层：默认焦点在取消，危险按钮叫「删除配置」。
    button(connectionSlot(), "删除这个配置…").click();
    const dialog = () => doc.querySelector<HTMLElement>('[role="dialog"]');
    await until(() => dialog() !== null, "删除配置的确认层出现");
    expect(
      dialog()!.textContent,
      "没有模型时不应声称有模型被移除",
    ).to.not.contain("个模型会一起移除");
    expect(
      dialog()!.textContent,
      "确认层没有说明已有对话会回退到哪里",
    ).to.contain("已有对话会保留，但会回退到「真实面板假接口」");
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
    await until(() => dialog() === null, "点取消后确认层收起");
    expect(
      (await readProfiles()).profiles.length,
      "取消后仍删除了配置",
    ).to.equal(2);

    button(connectionSlot(), "删除这个配置…").click();
    await until(() => dialog() !== null, "再次打开确认层");
    dialog()!
      .querySelector<HTMLButtonElement>('[data-choice="confirm"]')!
      .click();
    await until(
      async () => (await readProfiles()).profiles.length === 1,
      "确认后删除多建的配置",
    );
    expect(
      profileSelect(connectionSlot()).value,
      "删除后没有回退到唯一配置",
    ).to.equal(profileId);
  });

  it("新建态取消后恢复原工作区：模型、选择、反馈与撤销状态回到上次已保存", async function () {
    // 预置：在原配置里移除默认模型 Beta，制造可撤销的移除记录。
    const before = modelsOf(await readProfiles(), profileId);
    expect(before.length, "预置模型数量").to.be.greaterThan(0);
    const betaRow = () =>
      addedRows().find((row) => (row.textContent ?? "").includes("Beta"))!;
    button(betaRow(), "移除").click();
    await until(
      async () => modelsOf(await readProfiles(), profileId).length === 1,
      "预置移除落盘",
    );
    const undoBar = () =>
      modelsSlot().querySelector<HTMLElement>(".zah-model-undo");
    expect(undoBar(), "预置移除后没有撤销条").to.exist;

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
    );
  });

  it("删除最后一个配置要确认，删除后回到普通空态表单", async function () {
    const modelCount = modelsOf(await readProfiles(), profileId).length;
    expect(modelCount, "预置模型数量").to.be.greaterThan(0);
    button(connectionSlot(), "删除这个配置…").click();
    const dialog = () => doc.querySelector<HTMLElement>('[role="dialog"]');
    await until(() => dialog() !== null, "删除最后一个配置的确认层出现");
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
    );
    expect(
      profileSelect(connectionSlot()).options[0].textContent,
      "删除最后一个配置后没有回到普通空态表单",
    ).to.contain("新建供应商配置（未保存）");
    expect(nameInput(connectionSlot()).value).to.equal("");
    expect(endpointInput(connectionSlot()).value).to.equal("");
    expect(
      doc.querySelector<HTMLButtonElement>(
        "#zah-connection-slot .zah-pref-save",
      )?.textContent,
      "空态表单的保存按钮文案不对",
    ).to.contain("创建供应商配置");
    expect(modelRows().length, "空态仍渲染远程清单").to.equal(0);
    expect(addedRows().length, "空态仍渲染已添加模型").to.equal(0);
    expect(modelsSlot().textContent).to.contain("保存后自动拉取模型");
  });

  it("完整路径：新建 → 保存 → 拉取 → 添加 → 设默认 → 编辑 → 测试 → 移除撤销 → 删除配置回空态", async function () {
    // 起点是上一条用例删完最后一个配置后的普通空态。
    expect(
      (await readProfiles()).profiles,
      "路径起点不是空态",
    ).to.have.lengthOf(0);
    expect(nameInput(connectionSlot()).value, "空态表单不为空").to.equal("");
    expect(addedRows(), "空态仍渲染已添加模型").to.have.lengthOf(0);

    // 1. 新建并保存：首个有效保存才落盘，地址与密钥保存后自动拉取一次。
    server.requests.length = 0;
    setValue(endpointInput(connectionSlot()), FAKE_BASE_URL);
    setValue(nameInput(connectionSlot()), PROFILE_NAME);
    setValue(
      connectionSlot().querySelector<HTMLInputElement>("input[type=password]")!,
      TEST_KEY,
    );
    button(connectionSlot(), "创建供应商配置").click();
    await until(
      () => server.requests.some((request) => request.path === MODELS_PATH),
      "保存后自动拉取模型",
    );
    await until(
      () => modelRows().length === REMOTE_MODELS.length,
      "远程清单渲染",
    );
    const created = (await readProfiles()).profiles[0];
    expect(created, "新建后没有落盘").to.exist;
    profileId = created.id;
    expect(
      profileSelect(connectionSlot()).value,
      "下拉没有选中新配置",
    ).to.equal(profileId);
    await until(
      () =>
        server.requests.some(
          (request) =>
            request.path === MODELS_PATH && !!request.headers.authorization,
        ),
      "拉取请求头记录完整",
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
    await until(() => addedRows().length === 2, "已添加视图列出两个模型");
    expect(
      selectors(modelsSlot()),
      "模型区出现第二个默认选择器",
    ).to.have.lengthOf(0);

    // 3. 设默认：唯一入口在已添加行，立即生效并写盘。
    const betaRow = () =>
      addedRows().find((row) => (row.textContent ?? "").includes("Beta"))!;
    button(betaRow(), "设为默认").click();
    await until(
      async () =>
        modelsOf(await readProfiles(), profileId).some(
          (model) =>
            model.modelName === "fake-beta" && model.isDefault === true,
        ),
      "Beta 落盘为默认模型",
    );
    expect(
      resolveModel(await readProfiles(), profileId)?.model.modelName,
      "对话归属没有跟着新默认模型走",
    ).to.equal("fake-beta");

    // 4. 编辑模型详情：配置只读摘要 + 生成参数开关，保存只落当前模型。
    button(betaRow(), "编辑").click();
    await until(
      () =>
        connectionSlot().querySelector<HTMLElement>(".zah-config-summary")
          ?.hidden === false,
      "进入模型详情",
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
    );
    const storedModels = modelsOf(await readProfiles(), profileId);
    expect(
      storedModels.find((model) => model.modelName === "fake-alpha")
        ?.generationParams,
      "保存一个模型的生成参数污染了另一个模型",
    ).to.equal(undefined);

    // 5. 测试默认模型：请求体只用已保存配置、默认模型与启用的参数。
    server.requests.length = 0;
    button(defaultRow()!, "测试").click();
    await until(
      () => server.requests.some((request) => request.path === CHAT_PATH),
      "测试发出对话请求",
    );
    await until(
      () => /连接(成功|失败)/.test(modelsSlot().textContent ?? ""),
      "默认模型测试反馈",
    );
    expect(
      (modelsSlot().textContent ?? "").slice(-120),
      "测试反馈不是连接成功",
    ).to.contain("连接成功");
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
    button(alphaRow(), "移除").click();
    await until(
      async () => modelsOf(await readProfiles(), profileId).length === 1,
      "移除落盘",
    );
    expect(modelsSlot().textContent, "移除后没有说明对话回退后果").to.contain(
      "已移除",
    );
    button(modelsSlot(), "撤销").click();
    await until(
      async () => modelsOf(await readProfiles(), profileId).length === 2,
      "撤销恢复模型",
    );

    // 7. 删除配置要确认，确认后回到普通空态。
    button(connectionSlot(), "删除这个配置…").click();
    const dialog = () => doc.querySelector<HTMLElement>('[role="dialog"]');
    await until(() => dialog() !== null, "删除配置的确认层出现");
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
    );
    expect(
      profileSelect(connectionSlot()).options[0].textContent,
      "删除后没有回到普通空态表单",
    ).to.contain("新建供应商配置（未保存）");
    expect(addedRows(), "空态仍渲染已添加模型").to.have.lengthOf(0);
    expect(modelRows(), "空态仍渲染远程清单").to.have.lengthOf(0);

    // 8. 单页回归：无步骤、无引导、无营销卡片，标题只有供应商配置与模型。
    const text = doc.documentElement.textContent ?? "";
    expect(text, "面板仍有步骤编号").to.not.match(/[①②③④]/);
    for (const banned of ["首次使用", "完成引导", "推荐值", "立即升级"]) {
      expect(text, `面板仍有「${banned}」文案`).to.not.contain(banned);
    }
    expect(
      Array.from(doc.querySelectorAll(".zah-pref-heading")).map((heading) =>
        (heading.textContent ?? "").trim(),
      ),
      "面板标题不再是供应商配置 + 模型",
    ).to.deep.equal(["供应商配置", "模型"]);
    expect(
      selectors(connectionSlot()).length,
      "配置区下拉数量不对（多出第二个默认选择器或步骤控件）",
    ).to.equal(2);
  });
});
