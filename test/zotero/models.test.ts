// Seam 2a：真实 Zotero 内验证「已添加」与「添加模型」两个内部视图、拉取、勾选添加、
// 重拉不覆盖与测试默认模型的就近反馈。真实偏好面板渲染与密钥库故障需手工核对，见 docs/agents/seam2/models.md。
import {
  ADD_MODELS_ID,
  DIAGNOSTICS_STATUS_ID,
  FETCH_MODELS_BUTTON_ID,
  MODEL_VIEW_ADDED_ID,
  MODEL_VIEW_ADD_ID,
  SHOW_ADDED_ID,
  mountModelWorkspace,
} from "../../src/modules/prefs/modelWorkspace";
import type {
  ModelWorkspaceHandle,
  ModelWorkspaceHost,
} from "../../src/modules/prefs/modelWorkspace";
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
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import type { Transport } from "../../src/modules/pipeline/transport";

const TEST_KEY = "sk-seam2-seam2-test-key";
const XHTML_NS = "http://www.w3.org/1999/xhtml";

const MODELS_PAYLOAD = {
  object: "list",
  data: [
    {
      id: "seam2-echo",
      object: "model",
      display_name: "Seam2 Echo",
      context_window: 8192,
      modalities: { input: ["text", "image"] },
      reasoning: true,
      reasoning_levels: ["low", "medium", "high"],
    },
    { id: "seam2-text-only", context_window: 4096 },
    { id: "bare-model" },
  ],
};

/** 同名模型的元数据全变了：重拉只更新远程清单，已添加模型一个字段都不许被覆盖。 */
const OVERWRITE_PAYLOAD = {
  object: "list",
  data: [
    {
      id: "seam2-seed",
      display_name: "被接口改过的名字",
      context_window: 1000,
      modalities: { input: ["text"] },
      reasoning: false,
    },
  ],
};

function modelsPayload(count: number) {
  return {
    object: "list",
    data: Array.from({ length: count }, (_, index) => ({
      id: `seam2-bulk-${index + 1}`,
      object: "model",
    })),
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function chatResponse(content: string): Response {
  return jsonResponse({
    id: "chatcmpl-seam2",
    object: "chat.completion",
    model: "seam2-seed",
    choices: [
      {
        index: 0,
        message: {
          role: "assistant",
          content,
          reasoning_content: "非流式思考，应被丢弃。",
        },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
  });
}

interface Probe {
  host: HTMLElement;
  slot: HTMLElement;
  status: HTMLElement;
  workspace: ModelWorkspaceHandle;
  rows(): HTMLElement[];
  addedRows(): HTMLElement[];
  checkboxes(): HTMLInputElement[];
  count(): string;
  click(id: string): void;
  showView(view: "added" | "add"): void;
  remove(): void;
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

function exactButton(root: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from(root.querySelectorAll("button")).find(
    (button) => (button.textContent ?? "").trim() === text,
  );
  expect(found, `缺少「${text}」按钮`).to.exist;
  return found!;
}

describe("模型拉取与添加模型工作区（Seam 2a）", function () {
  this.timeout(30000);

  let win: any;
  let profileId = "";
  let original: ProfilesDocument;
  let originalLastProfileId: string;
  let document: ProfilesDocument;
  let baseline: ProfilesDocument;
  let probe: Probe | null = null;
  let requests: Array<{ url: string; body: any }> = [];
  let payload: unknown = MODELS_PAYLOAD;

  const responder: Transport = async (url, init) => {
    requests.push({
      url,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    });
    if (url.endsWith("/models")) {
      return jsonResponse(payload);
    }
    if (url.endsWith("/chat/completions")) {
      const body = requests[requests.length - 1].body;
      if (body?.model === "seam2-fail") {
        return jsonResponse(
          { error: { message: "invalid_request_error" } },
          400,
        );
      }
      return chatResponse("OK");
    }
    return new Response("not found", { status: 404 });
  };

  const mountProbe = (
    transport: Transport,
    options: {
      now?: () => number;
      profileId?: () => string;
      creating?: () => boolean;
    } = {},
  ): Probe => {
    const doc: Document = win.document;
    const host = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    host.id = "zah-model-workspace-probe";
    const slot = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    slot.id = "zah-models-slot";
    const status = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    status.id = DIAGNOSTICS_STATUS_ID;
    status.className = "zah-pref-status";
    status.setAttribute("role", "status");
    host.append(slot, status);
    doc.documentElement.append(host);

    const workspaceHost: ModelWorkspaceHost = {
      profileId: options.profileId ?? (() => profileId),
      creating: options.creating ?? (() => false),
      document: () => document,
      onDocumentChanged: (next) => {
        document = next;
      },
      transport,
      now: options.now,
    };
    const workspace = mountModelWorkspace(win as Window, workspaceHost);

    const viewButton = (id: string) =>
      doc.getElementById(id) as HTMLButtonElement | null;

    return {
      host,
      slot,
      status,
      workspace,
      rows: () =>
        Array.from(slot.querySelectorAll<HTMLElement>(".zah-model-row")),
      addedRows: () =>
        Array.from(slot.querySelectorAll<HTMLElement>(".zah-model-added-row")),
      checkboxes: () =>
        Array.from(
          slot.querySelectorAll<HTMLInputElement>(
            "#zah-model-items input[type=checkbox]",
          ),
        ),
      count: () =>
        slot.querySelector(".zah-model-count")?.textContent?.trim() ?? "",
      click: (id: string) => {
        const button = doc.getElementById(id) as HTMLButtonElement | null;
        expect(button, `缺少按钮 ${id}`).to.exist;
        button!.click();
      },
      showView: (view: "added" | "add") => {
        const id = view === "added" ? MODEL_VIEW_ADDED_ID : MODEL_VIEW_ADD_ID;
        expect(viewButton(id), `缺少视图切换按钮 ${id}`).to.exist;
        viewButton(id)!.click();
      },
      remove: () => {
        workspace.dispose();
        host.remove();
      },
    };
  };

  before(async function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    original = await readProfiles();
    originalLastProfileId = readLastProfileId();

    const profile = createProfile({
      name: "Seam2 本地假服务",
      baseURL: "http://127.0.0.1:8787/v1",
      keyCipher: (await encryptKey(TEST_KEY)).keyCipher,
    });
    const seed = createModel({
      modelName: "seam2-seed",
      displayName: "Seeded",
      contextWindow: 128000,
      multimodal: true,
    });
    seed.reasoningParams = { reasoning_effort: "high" };
    let next = upsertProfile(emptyProfilesDocument(), profile);
    next = upsertModel(next, profile.id, seed);
    next = setDefaultModel(next, profile.id, seed.id);
    await writeProfiles(next);
    writeLastProfileId(profile.id);
    baseline = next;
    document = next;
    profileId = profile.id;
  });

  after(async function () {
    probe?.remove();
    probe = null;
    await writeProfiles(original);
    writeLastProfileId(originalLastProfileId);
  });

  beforeEach(async function () {
    requests = [];
    payload = MODELS_PAYLOAD;
    await writeProfiles(baseline);
    document = baseline;
    if (probe) {
      probe.remove();
      probe = null;
    }
  });

  afterEach(function () {
    if (probe) {
      probe.remove();
      probe = null;
    }
  });

  /** 状态槽会保留上一次结果，先清空才能等到这一次的反馈。 */
  const fetchOnce = async (expected = "拉取到", message = "拉取反馈") => {
    probe!.status.textContent = "";
    probe!.click(FETCH_MODELS_BUTTON_ID);
    await until(() => probe!.status.textContent!.startsWith(expected), message);
  };

  it("待保存的新建配置只在标题同行说明保存后自动拉取，不渲染任何模型控件", function () {
    probe = mountProbe(responder, { creating: () => true });

    expect(probe.slot.textContent, "模型标题丢了").to.contain("模型");
    expect(probe.slot.textContent).to.contain("保存后自动拉取模型");
    expect(
      probe.host.querySelector(`#${FETCH_MODELS_BUTTON_ID}`),
      "新建态渲染了孤立拉取按钮",
    ).to.not.exist;
    expect(
      probe.host.querySelector(".zah-model-toolbar"),
      "新建态渲染了空工具栏",
    ).to.not.exist;
    expect(probe.host.querySelector("#zah-model-items"), "新建态渲染了空列表")
      .to.not.exist;
    expect(probe.host.querySelector(".zah-pager"), "新建态渲染了空分页").to.not
      .exist;
    expect(
      probe.host.querySelectorAll("button"),
      "新建态有多余按钮",
    ).to.have.lengthOf(0);
    expect(requests, "新建态不应发请求").to.have.lengthOf(0);
  });

  it("已添加视图直接列出显示名、接口模型名与能力徽标，默认模型行带测试动作", function () {
    probe = mountProbe(responder);

    const rows = probe.addedRows();
    expect(rows, "已添加视图没有列出已添加模型").to.have.lengthOf(1);
    const text = rows[0].textContent ?? "";
    expect(text).to.contain("Seeded");
    expect(text).to.contain("seam2-seed · 128K");
    expect(text, "已添加行缺少默认徽标").to.contain("默认");
    expect(text, "已添加行缺少能力徽标").to.contain("图片");
    expect(text).to.contain("思考");
    expect(
      rows[0].querySelectorAll(".zah-badge").length,
      "已添加行没有可见徽标",
    ).to.be.greaterThan(0);
    expect(
      Array.from(rows[0].querySelectorAll(".zah-badge")).map((badge) =>
        (badge.textContent ?? "").trim(),
      ),
      "能力信息没有直接可见",
    ).to.deep.equal(["默认", "图片", "思考"]);
    exactButton(rows[0], "测试");

    expect(
      probe.host.querySelector(`#${FETCH_MODELS_BUTTON_ID}`),
      "已添加视图不应有拉取按钮",
    ).to.not.exist;
    expect(probe.host.querySelector(".zah-pager"), "已添加视图不应有分页").to
      .not.exist;
    expect(probe.rows(), "已添加视图渲染了远程清单行").to.have.lengthOf(0);
  });

  it("已添加视图为空时给出「去添加模型」，切到添加视图后拉取按钮在搜索工具行右侧", function () {
    const empty = createProfile({ name: "空配置" });
    document = upsertProfile(document, empty);
    probe = mountProbe(responder, { profileId: () => empty.id });
    expect(probe.addedRows()).to.have.lengthOf(0);
    expect(probe.slot.textContent).to.contain("还没有添加模型");
    exactButton(probe.slot, "去添加模型").click();

    const toolbar = probe.slot.querySelector(".zah-model-search-toolbar");
    expect(toolbar, "添加视图缺少搜索工具行").to.exist;
    const search =
      toolbar!.querySelector<HTMLInputElement>(".zah-model-search");
    expect(search, "搜索工具行缺少搜索框").to.exist;
    expect(toolbar!.querySelector(".zah-model-count")).to.exist;
    const fetchButton = toolbar!.querySelector<HTMLButtonElement>(
      `#${FETCH_MODELS_BUTTON_ID}`,
    );
    expect(fetchButton, "拉取按钮不在搜索工具行里").to.exist;
    expect(
      Array.from(fetchButton!.parentElement!.children).at(-1),
      "拉取按钮不在搜索工具行右侧",
    ).to.equal(fetchButton);
    expect(
      win.document.querySelectorAll(`#${FETCH_MODELS_BUTTON_ID}`),
      "拉取按钮不唯一",
    ).to.have.lengthOf(1);

    // 空清单时不给空列表与空分页，只留一句引导。
    expect(
      probe.host.querySelector<HTMLElement>("#zah-model-items")?.hidden,
      "空清单仍渲染列表",
    ).to.equal(true);
    expect(
      probe.host.querySelector<HTMLElement>(".zah-pager")?.hidden,
      "空清单仍显示分页",
    ).to.equal(true);
    expect(probe.slot.textContent).to.contain("还没有拉取到模型");
  });

  it("按元数据拉取模型并提示显示名、窗口、多模态与可用思考档位", async function () {
    probe = mountProbe(responder);
    probe.showView("add");
    await fetchOnce();

    expect(requests[0].url).to.equal("http://127.0.0.1:8787/v1/models");
    expect(probe.status.textContent).to.equal("拉取到 3 个模型，可勾选添加");
    expect(probe.status.dataset.kind).to.equal("ok");

    const boxes = probe.checkboxes();
    expect(boxes.map((box) => box.value)).to.deep.equal([
      "seam2-echo",
      "seam2-text-only",
      "bare-model",
    ]);
    expect(boxes[0].checked).to.equal(false);

    const hints = probe.slot.textContent ?? "";
    expect(hints).to.contain("Seam2 Echo");
    expect(hints).to.contain("seam2-echo");
    expect(hints).to.contain("8K");
    expect(hints).to.contain("图片");
    expect(hints).to.contain("思考");
    expect(hints).to.contain("仅 ID · 能力未知");
    expect(hints).not.to.contain("不支持图片");
    expect(hints).not.to.contain("无思考");

    const rows = probe.rows();
    const hovers = rows.map((row) => row.title);
    expect(hovers[0]).to.contain("接口模型名 seam2-echo");
    expect(hovers[0]).to.contain("上下文窗口 8192 tokens");
    expect(hovers[0]).to.contain("支持图片输入");
    expect(hovers[0]).to.contain("可用思考档位 low / medium / high");
    expect(hovers[2]).to.contain("接口模型名 bare-model");
    expect(hovers[2]).to.contain("接口只返回 ID，能力按默认值处理");
    expect(hovers.join(" ")).not.to.contain("（不自动填写）");
  });

  it("勾选添加后填入元数据、首个模型成为默认、切回已添加视图且不重复创建", async function () {
    probe = mountProbe(responder);
    probe.showView("add");
    await fetchOnce();

    for (const box of probe.checkboxes()) {
      box.checked = true;
      box.dispatchEvent(new win.Event("change"));
    }
    probe.click(ADD_MODELS_ID);
    await until(
      () => probe!.status.textContent!.startsWith("已添加"),
      "添加反馈",
    );
    expect(probe.status.textContent).to.equal("已添加 3 个模型");

    const reloaded = await readProfiles();
    const models = modelsOf(reloaded, profileId);
    expect(models.map((model) => model.modelName)).to.deep.equal([
      "seam2-seed",
      "seam2-echo",
      "seam2-text-only",
      "bare-model",
    ]);
    const echo = models.find((model) => model.modelName === "seam2-echo")!;
    expect(echo.displayName).to.equal("Seam2 Echo");
    expect(echo.contextWindow).to.equal(8192);
    expect(echo.multimodal).to.equal(true);
    expect(echo.showReasoning).to.equal(true);
    expect(echo.reasoningParams).to.deep.equal({});

    const bare = models.find((model) => model.modelName === "bare-model")!;
    expect(bare.multimodal).to.equal(false);
    expect(bare.showReasoning).to.equal(true);
    expect(bare.contextWindow).to.equal(undefined);
    expect(bare.displayName).to.equal(undefined);
    expect(bare.reasoningParams).to.deep.equal({});
    expect(
      models.filter((model) => model.isDefault).map((model) => model.modelName),
      "首个添加的模型没有接棒默认",
    ).to.deep.equal(["seam2-seed"]);

    // 添加完自动切到已添加视图：4 个模型都在，能力直接可见。
    expect(probe.addedRows(), "添加后没有回到已添加视图").to.have.lengthOf(4);
    const addedText = probe.slot.textContent ?? "";
    expect(addedText).to.contain("Seam2 Echo");
    expect(addedText).to.contain("8K");
    expect(addedText).to.contain("图片");

    // 重拉：已添加的 3 个默认从添加视图隐藏，打开「显示已添加」后只读置灰。
    probe.showView("add");
    await fetchOnce("拉取到 3 个模型，其中", "第二次拉取反馈");
    expect(probe.status.textContent).to.equal(
      "拉取到 3 个模型，其中 3 个已添加",
    );
    expect(probe.rows(), "添加视图默认没有隐藏已添加模型").to.have.lengthOf(0);
    expect(probe.slot.textContent).to.contain(
      "匹配的模型都已经添加过了。勾选「显示已添加」可以查看。",
    );

    const showAdded = probe.host.querySelector<HTMLInputElement>(
      `#${SHOW_ADDED_ID}`,
    )!;
    expect(showAdded, "添加视图缺少显示已添加开关").to.exist;
    expect(showAdded.checked, "显示已添加应默认关闭").to.equal(false);
    showAdded.checked = true;
    showAdded.dispatchEvent(new win.Event("change", { bubbles: true }));

    await until(() => probe!.rows().length === 3, "显示已添加后列出 3 行");
    expect(
      probe.rows().every((row) => row.className.includes("--added")),
    ).to.equal(true);
    expect(
      probe.checkboxes().every((box) => box.disabled && !box.checked),
      "已添加项仍可勾选",
    ).to.equal(true);
    expect(probe.slot.textContent).to.contain("显示已添加（3）");
    expect(modelsOf(await readProfiles(), profileId)).to.have.lengthOf(4);
  });

  it("首个添加的模型自动成为默认模型并带测试动作", async function () {
    const fresh = createProfile({
      name: "新配置",
      baseURL: "http://127.0.0.1:8787/v1",
      keyCipher: (await encryptKey(TEST_KEY)).keyCipher,
    });
    document = upsertProfile(baseline, fresh);
    await writeProfiles(document);
    writeLastProfileId(fresh.id);
    probe = mountProbe(responder, { profileId: () => fresh.id });
    probe.showView("add");
    await fetchOnce();

    // 反序勾选：默认接棒按接口清单顺序，不按勾选先后。
    for (const id of ["seam2-text-only", "seam2-echo"]) {
      const box = probe
        .checkboxes()
        .find((candidate) => candidate.value === id)!;
      expect(box, `模型清单缺少 ${id} 勾选项`).to.exist;
      box.checked = true;
      box.dispatchEvent(new win.Event("change"));
    }
    probe.click(ADD_MODELS_ID);
    await until(
      () => probe!.status.textContent!.startsWith("已添加 2 个模型"),
      "添加反馈",
    );

    const models = modelsOf(await readProfiles(), fresh.id);
    expect(
      models.filter((model) => model.isDefault).map((model) => model.modelName),
      "首个添加的模型没有成为默认模型",
    ).to.deep.equal(["seam2-echo"]);

    const rows = probe.addedRows();
    expect(rows).to.have.lengthOf(2);
    expect(rows[0].textContent).to.contain("Seam2 Echo");
    expect(rows[0].textContent).to.contain("默认");
    exactButton(rows[0], "测试");
    expect(
      Array.from(rows[1].querySelectorAll("button")).map((button) =>
        (button.textContent ?? "").trim(),
      ),
      "非默认模型行不该有测试动作",
    ).to.deep.equal([]);
  });

  it("唯一「全选」覆盖全部未添加模型：跨分页、忽略搜索，计数真实，清除清空全部", async function () {
    payload = modelsPayload(45);
    probe = mountProbe(responder);
    probe.showView("add");
    await fetchOnce();
    expect(probe.rows(), "首屏行数不等于分页大小").to.have.lengthOf(20);

    const selectAll =
      probe.host.querySelector<HTMLButtonElement>("#zah-select-all")!;
    expect(selectAll, "添加视图缺少全选").to.exist;
    expect(selectAll.textContent?.trim(), "全选文案不唯一").to.equal("全选");

    const search =
      probe.slot.querySelector<HTMLInputElement>(".zah-model-search")!;
    search.value = "seam2-bulk-1";
    search.dispatchEvent(new win.Event("input", { bubbles: true }));
    await until(() => probe!.rows().length === 11, "搜索命中 11 行");

    selectAll.click();
    await until(
      () => probe!.count().includes("已选 45 个"),
      "全选覆盖全部未添加模型",
    );
    expect(probe.count()).to.contain("共 11 个");
    expect(
      probe.rows().every((row) => row.className.includes("--added")),
    ).to.equal(false);

    const clear = probe.host.querySelector<HTMLButtonElement>(
      "#zah-clear-selection",
    )!;
    clear.click();
    await until(() => probe!.count().includes("已选 0 个"), "清除选择清空全部");
    expect(probe.count()).to.contain("共 11 个");
  });

  it("重拉只更新远程清单：显示名、能力、思考参数与生成参数都不被覆盖，消失的模型仍可测试", async function () {
    const before = modelsOf(await readProfiles(), profileId)[0];
    payload = OVERWRITE_PAYLOAD;
    probe = mountProbe(responder);
    probe.showView("add");
    await fetchOnce();

    const after = modelsOf(await readProfiles(), profileId)[0];
    expect(after.displayName, "重拉覆盖了显示名").to.equal(before.displayName);
    expect(after.contextWindow, "重拉覆盖了上下文窗口").to.equal(
      before.contextWindow,
    );
    expect(after.multimodal, "重拉覆盖了图片能力").to.equal(true);
    expect(after.showReasoning, "重拉覆盖了思考能力").to.equal(true);
    expect(after.reasoningParams, "重拉覆盖了思考参数").to.deep.equal({
      reasoning_effort: "high",
    });
    expect(after.modelName).to.equal("seam2-seed");

    // 远程清单里没有这个模型了：已添加视图照样列出，并且能就地测试。
    probe.showView("added");
    expect(
      probe.addedRows(),
      "远程清单消失的模型从已添加视图丢了",
    ).to.have.lengthOf(1);
    exactButton(probe.addedRows()[0], "测试").click();
    await until(
      () => (probe!.addedRows()[0]?.textContent ?? "").includes("连接成功"),
      "消失的模型仍可测试",
    );
    expect(probe.addedRows()[0].textContent).to.contain("连接成功：Seeded");
  });

  it("拉取失败保留配置与已添加模型，只给重试，没有手输兜底", async function () {
    payload = { error: { message: "not found" } };
    const notFound: Transport = async (url, init) => {
      requests.push({
        url,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return jsonResponse({ error: { message: "not found" } }, 404);
    };
    probe = mountProbe(notFound);
    probe.showView("add");
    await fetchOnce("拉取失败", "拉取失败反馈");

    expect(probe.status.textContent).to.contain("接口地址不可用");
    expect(probe.status.textContent).to.contain("HTTP 404");
    expect(probe.status.textContent).not.to.contain(TEST_KEY);
    expect(probe.status.textContent, "失败态仍有手输兜底").to.not.contain(
      "手填",
    );
    expect(probe.status.textContent).to.not.contain("新增模型");
    expect(probe.slot.textContent, "失败态出现手动新增模型入口").to.not.contain(
      "新增模型",
    );
    expect(probe.checkboxes(), "拉取失败后仍渲染了模型行").to.have.lengthOf(0);
    const retry = probe.host.querySelector<HTMLButtonElement>(
      `#${FETCH_MODELS_BUTTON_ID}`,
    )!;
    expect(retry.textContent?.trim(), "失败后按钮没有变成重试").to.equal(
      "重试",
    );

    // 配置与已添加模型都还在。
    expect((await readProfiles()).profiles).to.have.lengthOf(1);
    probe.showView("added");
    expect(probe.addedRows()).to.have.lengthOf(1);
  });

  it("测试动作在模型旁发非流式请求，成功与失败结果都只出现在该行", async function () {
    probe = mountProbe(responder, { now: () => 1_000 });
    exactButton(probe.addedRows()[0], "测试").click();
    await until(
      () => (probe!.addedRows()[0]?.textContent ?? "").includes("连接"),
      "测试结果反馈",
    );

    const rowStatus = probe
      .addedRows()[0]
      .querySelector<HTMLElement>(".zah-model-row-status");
    expect(rowStatus, "测试结果不在模型行里").to.exist;
    expect(rowStatus!.textContent).to.equal("连接成功：Seeded，耗时 0 ms");
    expect(rowStatus!.dataset.kind).to.equal("ok");
    expect(probe.status.textContent, "测试结果串到了页面状态槽").to.equal("");
    const [request] = requests;
    expect(request.url).to.equal("http://127.0.0.1:8787/v1/chat/completions");
    expect(request.body.model).to.equal("seam2-seed");
    expect(request.body.stream).to.equal(false);
    expect(request.body.stream_options).to.equal(undefined);
    expect(request.body.max_tokens).to.equal(undefined);
    expect(request.body.messages).to.have.lengthOf(1);
    expect(request.body.messages[0].content).to.contain("OK");
    expect(
      request.body.reasoning_effort,
      "测试没有带上已保存的思考参数",
    ).to.equal("high");
    expect(rowStatus!.textContent).not.to.contain(TEST_KEY);
  });

  it("测试失败显示 HTTP 状态与接口错误摘要，不泄露密钥", async function () {
    const failProfile = createProfile({
      name: "Seam2 失败配置",
      baseURL: "http://127.0.0.1:8787/v1",
      keyCipher: (await encryptKey(TEST_KEY)).keyCipher,
    });
    let next = upsertProfile(document, failProfile);
    const failModel = createModel({ modelName: "seam2-fail" });
    next = upsertModel(next, failProfile.id, failModel);
    next = setDefaultModel(next, failProfile.id, failModel.id);
    await writeProfiles(next);
    const previousLast = readLastProfileId();
    writeLastProfileId(failProfile.id);

    try {
      document = next;
      probe = mountProbe(responder, { profileId: () => failProfile.id });
      exactButton(probe.addedRows()[0], "测试").click();
      await until(
        () => (probe!.addedRows()[0]?.textContent ?? "").includes("连接"),
        "连接失败反馈",
      );

      const rowStatus = probe
        .addedRows()[0]
        .querySelector<HTMLElement>(".zah-model-row-status")!;
      expect(rowStatus.textContent).to.equal("连接失败：服务端返回 400");
      expect(rowStatus.dataset.kind).to.equal("danger");
      expect(rowStatus.textContent).not.to.contain(TEST_KEY);
      expect(JSON.stringify(rowStatus.textContent)).not.to.contain("oskv1:");
    } finally {
      writeLastProfileId(previousLast);
      await writeProfiles(next);
      document = await readProfiles();
    }
  });

  describe("需手工验收（Seam 2b）", function () {
    it("重启 Zotero 后偏好面板仍显示已拉取的模型", function () {
      this.skip();
    });

    it("系统密钥库不可用时拉取与测试提示重新输入密钥", function () {
      this.skip();
    });
  });
});
