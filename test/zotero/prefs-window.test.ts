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
  expect(found, "连接区缺少自定义地址输入框").to.exist;
  return found!;
}

function endpointSelect(root: ParentNode): HTMLSelectElement {
  const found = selectors(root).find((select) =>
    Array.from(select.options).some((option) => option.value === "__custom__"),
  );
  expect(found, "连接区缺少接口地址预设下拉").to.exist;
  return found;
}

function profileSelect(root: ParentNode): HTMLSelectElement {
  const found = selectors(root)[0];
  expect(found, "连接区缺少配置下拉").to.exist;
  return found;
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

  it("窗口打开后 pane 的 XHTML 里挂载了配置表单", function () {
    expect(doc.documentElement.getAttribute("windowtype")).to.equal(
      "zotero:pref",
    );
    expect(
      Array.from(doc.styleSheets).some((sheet) =>
        String(sheet.href ?? "").includes("preferences.css"),
      ),
      "面板没有加载产品 preferences.css",
    ).to.equal(true);
    expect(button(doc, "新增配置"), "缺少新增配置按钮").to.exist;
    expect(doc.getElementById("zah-fetch-models"), "缺少重新拉取模型按钮").to
      .exist;
    expect(doc.getElementById("zah-test-connection"), "缺少测试连接按钮").to
      .exist;
    expect(doc.getElementById("zah-clear-conversations")).to.exist;
    expect(
      doc.querySelectorAll("textarea").length,
      "pane 里 textarea 数量异常，疑似重复挂载",
    ).to.equal(2);
    expect(
      doc.querySelectorAll("#zah-model-picker").length,
      "pane 里模型清单容器数量异常，疑似重复挂载",
    ).to.equal(1);
    expect(profileSelect(connectionSlot()).disabled).to.equal(true);
    expect(
      profileSelect(connectionSlot()).options[0].textContent,
      "空态没有引导新增配置",
    ).to.contain("暂无配置");
  });

  it("在面板里新增配置、填自定义地址与密钥、保存后自动拉取模型", async function () {
    button(doc, "新增配置").click();
    await until(
      () => profileSelect(connectionSlot()).disabled === false,
      "新增配置后配置下拉可用",
    );
    profileId = profileSelect(connectionSlot()).value;
    expect(profileId, "新增配置后没有选中新配置")
      .to.be.a("string")
      .and.not.equal("");

    const endpoint = endpointSelect(connectionSlot());
    setValue(endpoint, "__custom__");
    const address = Array.from(
      connectionSlot().querySelectorAll<HTMLInputElement>("input[type=text]"),
    ).find((input) => (input.placeholder ?? "").includes("https://"));
    expect(address, "切到自定义后缺少接口地址输入框").to.exist;
    setValue(address!, FAKE_BASE_URL);

    const name = Array.from(
      connectionSlot().querySelectorAll<HTMLInputElement>("input[type=text]"),
    ).find((input) => (input.placeholder ?? "").includes("Magpie"));
    expect(name, "缺少配置名称输入框").to.exist;
    setValue(name!, PROFILE_NAME);

    const key = connectionSlot().querySelector<HTMLInputElement>(
      "input[type=password]",
    );
    expect(key, "缺少密钥输入框").to.exist;
    setValue(key!, TEST_KEY);

    server.requests.length = 0;
    const save = doc.querySelector<HTMLButtonElement>(
      "#zah-connection-slot .zah-pref-save",
    );
    expect(save, "缺少保存连接按钮").to.exist;
    expect(save!.disabled, "填完必填项后保存连接仍不可用").to.equal(false);
    save!.click();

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

    const fetchRequest = server.requests.find(
      (request) => request.path === MODELS_PATH,
    )!;
    expect(fetchRequest.method).to.equal("GET");
    expect(
      fetchRequest.headers.authorization,
      "拉取模型请求没有带测试密钥",
    ).to.equal(`Bearer ${TEST_KEY}`);
    expect(connectionStatus(), "保存连接后没有给面板内反馈").to.contain(
      "已保存连接",
    );
    expect(diagnosticsStatus(), "自动拉取后没有给出模型数量").to.contain(
      `拉取到 ${REMOTE_MODELS.length} 个模型`,
    );
    expect(modelRows().length).to.equal(REMOTE_MODELS.length);
    expect(modelBoxes().every((box) => box.checked === false)).to.equal(true);

    const stored = await readProfiles();
    expect(stored.profiles).to.have.lengthOf(1);
    expect(stored.profiles[0].name).to.equal(PROFILE_NAME);
    expect(stored.profiles[0].baseURL).to.equal(FAKE_BASE_URL);
    expect(
      await decryptKey(stored.profiles[0].keyCipher),
      "面板保存的密钥解不回测试值",
    ).to.equal(TEST_KEY);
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

  it("新增模型只进内存，填名保存后才落盘", async function () {
    const before = modelsOf(await readProfiles(), profileId);
    button(advancedSlot(), "新增模型").click();

    const modelSelect = selectors(advancedSlot())[0];
    const labels = Array.from(modelSelect.options).map(
      (option) => option.textContent ?? "",
    );
    expect(labels.length, "新增模型后下拉没有多出一项").to.equal(
      before.length + 1,
    );

    const storedAfterAdd = modelsOf(await readProfiles(), profileId);
    expect(
      storedAfterAdd.map((model) => model.modelName).sort(),
      "新增的空模型直接落盘了",
    ).to.deep.equal(before.map((model) => model.modelName).sort());

    const modelNameInput = Array.from(
      advancedSlot().querySelectorAll<HTMLInputElement>("input[type=text]"),
    ).find((input) => (input.placeholder ?? "").includes("glm-4.6"));
    expect(modelNameInput, "高级设置区缺少接口模型名输入框").to.exist;
    setValue(modelNameInput!, "fake-manual");
    doc
      .querySelector<HTMLButtonElement>("#zah-connection-slot .zah-pref-save")!
      .click();

    await until(
      async () =>
        modelsOf(await readProfiles(), profileId).some(
          (model) => model.modelName === "fake-manual",
        ),
      "手输模型名保存后落盘",
    );

    // 还原现场：后面的用例按落盘模型数量断言模型菜单。
    button(advancedSlot(), "删除模型").click();
    await until(
      async () =>
        !modelsOf(await readProfiles(), profileId).some(
          (model) => model.modelName === "fake-manual",
        ),
      "删除手输模型后落盘不再包含它",
    );
  });

  it("选中模型设为默认后只有它被标记为默认", async function () {
    const modelSelect = selectors(advancedSlot())[0];
    const beta = Array.from(modelSelect.options).find((option) =>
      (option.textContent ?? "").includes("Beta"),
    );
    expect(beta, "模型下拉缺少 Beta").to.exist;
    setValue(modelSelect, beta!.value);
    button(modelsSlot(), "设为默认").click();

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

    const name = Array.from(
      connectionSlot().querySelectorAll<HTMLInputElement>("input[type=text]"),
    ).find((input) => (input.placeholder ?? "").includes("Magpie"));
    expect(name?.value, "重开后配置名称没填回表单").to.equal(PROFILE_NAME);
    const address = Array.from(
      connectionSlot().querySelectorAll<HTMLInputElement>("input[type=text]"),
    ).find((input) => (input.placeholder ?? "").includes("https://"));
    expect(address?.value, "重开后接口地址没填回表单").to.equal(FAKE_BASE_URL);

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

  it("浏览接口地址预设选项时下拉不被摘出文档", function () {
    const back = buttons(connectionSlot(), "返回预设")[0];
    if (back && !back.hidden) {
      back.click();
    }
    const endpoint = endpointSelect(connectionSlot());
    const address = endpointInput(connectionSlot());
    expect(endpoint.isConnected, "端点下拉初始就不在文档里").to.equal(true);
    const nodes = elementSnapshot(connectionSlot());
    for (const option of Array.from(endpoint.options)) {
      endpoint.value = option.value;
      endpoint.dispatchEvent(new win.Event("change", { bubbles: true }));
      expect(
        endpoint.isConnected,
        `浏览预设「${option.textContent}」时端点下拉被摘出文档`,
      ).to.equal(true);
      expect(
        sameElements(nodes, elementSnapshot(connectionSlot())),
        `浏览预设「${option.textContent}」时连接区控件树被重建`,
      ).to.equal(true);
    }

    setValue(endpoint, "__custom__");
    expect(address.hidden, "切到自定义后地址输入框没有出现").to.equal(false);
    expect(address.disabled, "切到自定义后地址输入框仍被禁用").to.equal(false);
    expect(endpoint.isConnected, "切到自定义后端点下拉被摘出文档").to.equal(
      true,
    );
    const preset = Array.from(endpoint.options).find((option) =>
      /^https?:\/\//.test(option.value),
    );
    setValue(endpoint, preset!.value);
    expect(address.hidden, "选回预设后地址输入框仍然显示").to.equal(true);
    expect(address.value, "选回预设后地址没写回输入框").to.equal(preset!.value);
    expect(endpoint.isConnected).to.equal(true);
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

  it("切换当前配置时不重建配置下拉本身，模型下拉跟着切换", async function () {
    button(doc, "新增配置").click();
    await until(
      () => profileSelect(connectionSlot()).options.length === 2,
      "新增第二个配置后配置下拉出现两项",
    );
    const extraId = profileSelect(connectionSlot()).value;
    expect(extraId, "新增配置后没有选中新配置").to.not.equal(profileId);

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

    const modelSelect = selectors(advancedSlot())[0];
    const labels = Array.from(modelSelect.options).map(
      (option) => option.textContent ?? "",
    );
    expect(labels.join("|"), "切换配置后模型下拉没有跟着切换").to.contain(
      "Alpha",
    );
    expect(
      modelSelect.selectedIndex,
      "切换配置后模型下拉没有选中默认模型",
    ).to.be.greaterThanOrEqual(0);
    expect(
      modelSelect.options[modelSelect.selectedIndex].textContent,
      "切换配置后选中的不是落盘默认模型",
    ).to.contain("Beta（默认）");

    setValue(select, extraId);
    await until(
      () => profileSelect(connectionSlot()).value === extraId,
      "选中多建的配置",
    );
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
});
