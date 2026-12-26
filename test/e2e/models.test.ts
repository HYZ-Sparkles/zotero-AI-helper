// e2e S2-7：真实 Zotero 内验证「已添加」与「添加模型」两个内部视图、拉取、勾选添加、
// 拉取不覆盖与测试默认模型的就近反馈。真实偏好面板窗口由 `test/e2e/prefs-window.test.ts`
// 「S2-7 真实偏好面板窗口里的供应商配置」覆盖，密钥库不可用由 `test/e2e/storage-faults.test.ts`
// 「S2-5.3 密钥落盘原文与密钥库不可用（US 25–26）」覆盖。
import {
  ADD_MODELS_ID,
  MODEL_TEST_STATUS_ID,
  FETCH_MODELS_BUTTON_ID,
  MODEL_VIEW_ADDED_ID,
  MODEL_VIEW_LIST_ID,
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
import { SavedRevisions } from "../../src/modules/prefs/savedConfig";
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

const TEST_KEY = "sk-seam2-seam2-test-key";
const XHTML_NS = "http://www.w3.org/1999/xhtml";

const MODELS_PAYLOAD = {
  object: "list",
  data: [
    {
      id: "seam2-echo",
      object: "model",
      display_name: "e2e Echo",
      context_window: 8192,
      modalities: { input: ["text", "image"] },
      reasoning: true,
      effort: {
        supported_levels: ["low", "medium", "high"],
        default_level: "medium",
      },
    },
    { id: "seam2-text-only", context_window: 4096 },
    { id: "bare-model" },
  ],
};

/** 同名模型的元数据全变了：拉取只更新模型清单，模型一个字段都不许被覆盖。 */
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
          reasoning_content: "非流式思考过程，应被丢弃。",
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
  fetchStatus(): HTMLElement | null;
  fetchButton(): HTMLButtonElement | null;
  click(id: string): void;
  showView(view: "added" | "add"): void;
  remove(): void;
}

function exactButton(root: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from<HTMLButtonElement>(
    root.querySelectorAll("button"),
  ).find((button) => (button.textContent ?? "").trim() === text);
  expect(found, `缺少「${text}」按钮`).to.exist;
  return found!;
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
  ).map((button) => button.dataset.action ?? "");
}

describe("S2-7 模型拉取与添加模型工作区", function () {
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
  let revisions = new SavedRevisions();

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
      if (body?.model === "seam2-params-rejected") {
        return jsonResponse(
          { error: { message: "unsupported parameter: temperature" } },
          400,
        );
      }
      if (body?.model === "seam2-effort-rejected") {
        return jsonResponse(
          { error: { message: "unsupported parameter: reasoning_effort" } },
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
      profileEditDirty?: () => boolean;
      resolveProfileEdit?: () => Promise<boolean>;
      detailLog?: boolean[];
      dirty?: () => boolean;
      revisions?: SavedRevisions;
    } = {},
  ): Probe => {
    const doc: Document = win.document;
    const host = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    host.id = "zah-model-workspace-probe";
    const slot = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    slot.id = "zah-models-slot";
    const status = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    status.id = MODEL_TEST_STATUS_ID;
    status.className = "zah-pref-status";
    status.setAttribute("role", "status");
    host.append(slot, status);
    doc.documentElement!.append(host);

    const workspaceHost: ModelWorkspaceHost = {
      profileId: options.profileId ?? (() => profileId),
      creating: options.creating ?? (() => false),
      document: () => document,
      profileEditDirty: options.profileEditDirty,
      resolveProfileEdit: options.resolveProfileEdit,
      dirty: options.dirty ?? (() => false),
      revisions: options.revisions ?? revisions,
      onDocumentChanged: (next, changedProfileId) => {
        document = next;
        revisions.bump(changedProfileId);
      },
      onDetailChanged: (open) => options.detailLog?.push(open),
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
      fetchStatus: () =>
        slot.querySelector<HTMLElement>(".zah-model-fetch-status"),
      fetchButton: () =>
        slot.querySelector<HTMLButtonElement>(`#${FETCH_MODELS_BUTTON_ID}`),
      click: (id: string) => {
        const button = doc.getElementById(id) as HTMLButtonElement | null;
        expect(button, `缺少按钮 ${id}`).to.exist;
        button!.click();
      },
      showView: (view: "added" | "add") => {
        const id = view === "added" ? MODEL_VIEW_ADDED_ID : MODEL_VIEW_LIST_ID;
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
      name: "e2e 本地假服务",
      baseURL: "http://127.0.0.1:8787/v1",
      keyCipher: (await encryptKey(TEST_KEY)).keyCipher,
    });
    const seed = createModel({
      modelName: "seam2-seed",
      displayName: "Seeded",
      contextWindow: 128000,
      multimodal: true,
    });
    seed.reasoningLevels = ["none", "low", "high", "max"];
    seed.reasoningEffort = "high";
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
    revisions = new SavedRevisions();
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

  /** 拉取按钮从「正在拉取…」回到常态即一次拉取结束，成功与失败都等到这一刻。 */
  const fetchOnce = async (message = "拉取反馈") => {
    probe!.status.textContent = "";
    probe!.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.fetchButton()?.textContent?.trim() !== "正在拉取…",
      message,
    );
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

  it("已添加视图直接列出显示名、接口模型名与能力徽标，模型行带测试动作", function () {
    probe = mountProbe(responder);

    const rows = probe.addedRows();
    expect(rows, "已添加视图没有列出模型").to.have.lengthOf(1);
    const text = rows[0].textContent ?? "";
    expect(text).to.contain("Seeded");
    expect(text).to.contain("seam2-seed · 128K");
    expect(text, "已添加行缺少默认徽标").to.contain("默认");
    expect(text, "已添加行缺少能力徽标").to.contain("图片");
    expect(text).to.contain("思考 · high");
    expect(
      rows[0].querySelectorAll(".zah-badge").length,
      "已添加行没有可见徽标",
    ).to.be.greaterThan(0);
    expect(
      Array.from<HTMLElement>(rows[0].querySelectorAll(".zah-badge")).map(
        (badge) => (badge.textContent ?? "").trim(),
      ),
      "能力信息没有直接可见",
    ).to.deep.equal(["默认", "图片", "思考 · high"]);
    expect(text, "行里仍有旧「未验证」文字徽标").to.not.contain("未验证");
    rowAction(rows[0], "test");

    expect(
      probe.host.querySelector(`#${FETCH_MODELS_BUTTON_ID}`),
      "已添加视图不应有拉取按钮",
    ).to.not.exist;
    expect(probe.host.querySelector(".zah-pager"), "已添加视图不应有分页").to
      .not.exist;
    expect(probe.rows(), "已添加视图渲染了模型清单行").to.have.lengthOf(0);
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
      Array.from(fetchButton!.parentElement!.children)
        .filter((child) => child.localName === "button")
        .at(-1),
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

  it("按元数据拉取模型并提示显示名、窗口、多模态与思考强度", async function () {
    probe = mountProbe(responder);
    probe.showView("add");
    await fetchOnce();

    expect(requests[0].url).to.equal("http://127.0.0.1:8787/v1/models");
    expect(probe.fetchStatus()?.hidden, "成功时仍显示拉取错误").to.equal(true);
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
    expect(hints).to.contain("e2e Echo");
    expect(hints).to.contain("seam2-echo");
    expect(hints).to.contain("8K");
    expect(hints).to.contain("图片");
    expect(hints).to.contain("思考");
    expect(hints).to.contain("仅 ID · 能力未知");
    expect(hints).not.to.contain("不支持图片");
    const badgeTexts = probe
      .rows()
      .flatMap((row) =>
        Array.from<HTMLElement>(row.querySelectorAll(".zah-badge")),
      )
      .map((badge) => badge.textContent ?? "");
    expect(badgeTexts.join(" "), "出现了否定能力徽标").not.to.match(
      /不支持|无思考|不含图片|未声明/,
    );

    const rows = probe.rows();
    const hovers = rows.map((row) => row.title);
    expect(hovers[0]).to.contain("接口模型名 seam2-echo");
    expect(hovers[0]).to.contain("上下文窗口 8192 tokens");
    expect(hovers[0]).to.contain("支持图片输入");
    expect(hovers[0]).to.contain(
      "可用思考强度 low / medium / high，接口默认 medium",
    );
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
    expect(echo.displayName).to.equal("e2e Echo");
    expect(echo.contextWindow).to.equal(8192);
    expect(echo.multimodal).to.equal(true);
    expect(echo.showReasoning).to.equal(true);
    expect(echo.reasoningLevels).to.deep.equal(["low", "medium", "high"]);
    expect(echo.reasoningEffort).to.equal(undefined);

    const bare = models.find((model) => model.modelName === "bare-model")!;
    expect(bare.multimodal).to.equal(false);
    expect(bare.showReasoning).to.equal(true);
    expect(bare.contextWindow).to.equal(undefined);
    expect(bare.displayName).to.equal(undefined);
    expect(bare.reasoningLevels).to.deep.equal([]);
    expect(bare.reasoningEffort).to.equal(undefined);
    expect(
      models.filter((model) => model.isDefault).map((model) => model.modelName),
      "首个添加的模型没有接棒默认",
    ).to.deep.equal(["seam2-seed"]);

    // 添加完自动切到已添加视图：4 个模型都在，能力直接可见。
    expect(probe.addedRows(), "添加后没有回到已添加视图").to.have.lengthOf(4);
    const addedText = probe.slot.textContent ?? "";
    expect(addedText).to.contain("e2e Echo");
    expect(addedText).to.contain("8K");
    expect(addedText).to.contain("图片");

    // 拉取：已添加的 3 个默认从添加视图隐藏，打开「显示已添加」后只读置灰。
    probe.showView("add");
    await fetchOnce("第二次拉取反馈");
    expect(probe.status.textContent).to.equal(
      "拉取到 3 个模型，其中 3 个已添加",
    );
    expect(probe.rows(), "添加视图默认没有隐藏已添加的模型").to.have.lengthOf(
      0,
    );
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
    expect(rows[0].textContent).to.contain("e2e Echo");
    expect(rows[0].textContent).to.contain("默认");
    rowAction(rows[0], "test");
    expect(rowActions(rows[1]), "非默认模型行的操作不对").to.deep.equal([
      "default",
      "test",
      "edit",
      "remove",
    ]);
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

  it("设默认的唯一入口在已添加行：默认行星标禁用，其余行星标可点；每行都能测自己的模型", async function () {
    const extra = createModel({
      modelName: "seam2-extra",
      displayName: "Extra",
    });
    document = upsertModel(document, profileId, extra);
    probe = mountProbe(responder);

    const actionsOf = (index: number) => rowActions(probe!.addedRows()[index]);
    expect(actionsOf(0), "默认行的动作不是固定四列").to.deep.equal([
      "default",
      "test",
      "edit",
      "remove",
    ]);
    expect(actionsOf(1), "非默认行的动作不是固定四列").to.deep.equal([
      "default",
      "test",
      "edit",
      "remove",
    ]);
    const defaultStar = rowAction(probe.addedRows()[0], "default");
    expect(defaultStar.disabled, "默认行星标仍可点").to.equal(true);
    expect(defaultStar.title, "默认行星标的悬停提示不对").to.equal(
      "当前默认模型",
    );
    expect(
      defaultStar.getAttribute("aria-label"),
      "默认行星标缺少无障碍标签",
    ).to.equal("当前默认模型");
    const makeDefault = rowAction(probe.addedRows()[1], "default");
    expect(makeDefault.disabled, "非默认行星标不可点").to.equal(false);
    expect(makeDefault.title, "设为默认的悬停提示不够简洁").to.equal(
      "设为默认",
    );
    expect(
      makeDefault.getAttribute("aria-label"),
      "设为默认缺少无障碍标签",
    ).to.equal("将 Extra 设为默认");

    makeDefault.click();
    await until(
      async () =>
        modelsOf(await readProfiles(), profileId).some(
          (model) => model.modelName === "seam2-extra" && model.isDefault,
        ),
      "设为默认后落盘",
    );
    const models = modelsOf(await readProfiles(), profileId);
    expect(
      models.filter((model) => model.isDefault).map((model) => model.modelName),
      "默认模型标记不唯一",
    ).to.deep.equal(["seam2-extra"]);

    expect(
      rowAction(probe.addedRows()[1], "default").disabled,
      "设默认后新默认行星标仍可点",
    ).to.equal(true);
    expect(
      rowAction(probe.addedRows()[0], "default").disabled,
      "设默认后旧默认行星标没有恢复可点",
    ).to.equal(false);
    expect(
      probe.status.textContent,
      "设为默认后在页面底部弹了多余提示",
    ).to.equal("");
    // 每行的测试只打该行的模型：旧默认行（现在是第二行）测的是它自己。
    requests = [];
    rowAction(probe.addedRows()[0], "test").click();
    await until(
      () => /测试(通过|失败)/.test(probe!.addedRows()[0]?.textContent ?? ""),
      "旧默认行的测试反馈",
    );
    expect(requests[0].body.model, "测试没有打到该行的模型").to.equal(
      "seam2-seed",
    );
    expect(
      probe.addedRows()[1].textContent,
      "测试结果串到了别的行",
    ).to.not.contain("测试通过");
  });

  it("移除立即落盘并可撤销：撤销恢复原位置与原默认，提示说明对话回退", async function () {
    const middle = createModel({
      modelName: "seam2-middle",
      displayName: "Middle",
    });
    const extra = createModel({
      modelName: "seam2-extra",
      displayName: "Extra",
    });
    document = upsertModel(document, profileId, middle);
    document = upsertModel(document, profileId, extra);
    const before = modelsOf(document, profileId);
    probe = mountProbe(responder);
    expect(probe.addedRows()).to.have.lengthOf(3);

    rowAction(probe.addedRows()[1], "remove").click();
    await until(
      async () => modelsOf(await readProfiles(), profileId).length === 2,
      "移除立即落盘",
    );
    expect(
      modelsOf(await readProfiles(), profileId).map((model) => model.modelName),
      "移除的模型不对",
    ).to.deep.equal(["seam2-seed", "seam2-extra"]);

    const undo = probe.slot.querySelector<HTMLElement>(".zah-model-undo");
    expect(undo, "移除后没有撤销条").to.exist;
    expect(undo!.textContent).to.contain("已移除「Middle」");
    expect(undo!.textContent, "没有说明已有对话的去向").to.contain(
      "已有对话会回退到默认模型「Seeded」",
    );
    exactButton(undo!, "撤销").click();

    await until(
      async () => modelsOf(await readProfiles(), profileId).length === 3,
      "撤销后恢复模型",
    );
    const restored = modelsOf(await readProfiles(), profileId);
    expect(
      restored.map((model) => model.modelName),
      "撤销没有恢复原位置",
    ).to.deep.equal(before.map((model) => model.modelName));
    expect(
      restored
        .filter((model) => model.isDefault)
        .map((model) => model.modelName),
      "撤销没有恢复原默认",
    ).to.deep.equal(["seam2-seed"]);
    expect(probe.slot.querySelector(".zah-model-undo"), "撤销后撤销条仍在").to
      .not.exist;
  });

  it("移除默认模型时由现有规则接棒，撤销把默认一起恢复", async function () {
    const extra = createModel({
      modelName: "seam2-extra",
      displayName: "Extra",
    });
    document = upsertModel(document, profileId, extra);
    probe = mountProbe(responder);

    rowAction(probe.addedRows()[0], "remove").click();
    await until(
      async () =>
        modelsOf(await readProfiles(), profileId).some(
          (model) => model.modelName === "seam2-extra" && model.isDefault,
        ),
      "默认接棒",
    );
    expect(
      modelsOf(await readProfiles(), profileId).map((model) => model.modelName),
    ).to.deep.equal(["seam2-extra"]);
    expect(probe.slot.textContent, "接棒后没有把新默认标出来").to.contain(
      "默认",
    );

    exactButton(
      probe.slot.querySelector<HTMLElement>(".zah-model-undo")!,
      "撤销",
    ).click();
    await until(
      async () => modelsOf(await readProfiles(), profileId).length === 2,
      "撤销恢复默认模型",
    );
    expect(
      modelsOf(await readProfiles(), profileId)
        .filter((model) => model.isDefault)
        .map((model) => model.modelName),
      "撤销没有把默认一起恢复",
    ).to.deep.equal(["seam2-seed"]);
  });

  it("移除最后一个模型后提示该配置暂不可提问", async function () {
    probe = mountProbe(responder);
    rowAction(probe.addedRows()[0], "remove").click();
    await until(
      async () => modelsOf(await readProfiles(), profileId).length === 0,
      "移除唯一模型",
    );
    const undo = probe.slot.querySelector<HTMLElement>(".zah-model-undo");
    expect(undo, "移除后没有撤销条").to.exist;
    expect(undo!.textContent).to.contain("已移除「Seeded」");
    expect(undo!.textContent, "空配置的对话去向说明不准确").to.contain(
      "已有对话会保留，但该配置下暂不可提问",
    );
    expect(probe.slot.textContent).to.contain("还没有添加模型");
  });

  it("打开模型进详情：接口模型名只读、生成参数逐项开关、只有一条保存模型操作栏", function () {
    const detailLog: boolean[] = [];
    probe = mountProbe(responder, { detailLog });

    const rowMain = probe
      .addedRows()[0]
      .querySelector<HTMLElement>(".zah-model-row-main");
    expect(rowMain, "已添加行缺少模型信息区").to.exist;
    expect(
      rowMain!.getAttribute("role"),
      "左侧模型信息区仍充当按钮入口",
    ).to.not.equal("button");
    rowMain!.click();
    expect(
      probe.slot.querySelector(".zah-model-detail"),
      "点左侧模型信息区就打开了编辑页",
    ).to.not.exist;
    expect(detailLog, "左侧信息区仍是详情入口").to.deep.equal([]);

    rowAction(probe.addedRows()[0], "edit").click();

    const detail = probe.slot.querySelector<HTMLElement>(".zah-model-detail");
    expect(detail, "点铅笔图标没有进入模型详情").to.exist;
    expect(detailLog, "偏好面板没有收到详情状态").to.deep.equal([true]);
    expect(probe.addedRows(), "详情态仍渲染已添加列表").to.have.lengthOf(0);
    expect(
      win.document.getElementById("zah-model-view-added"),
      "详情态仍有第二个视图切换入口",
    ).to.not.exist;
    expect(
      win.document.getElementById("zah-model-detail-back")?.textContent,
      "详情缺少返回模型列表的入口",
    ).to.contain("返回模型列表");

    // 接口模型名只读：详情里没有任何输入框承载它。
    const readOnlyName = detail!.querySelector(".zah-model-detail-id");
    expect(readOnlyName?.textContent, "详情没有显示接口模型名").to.equal(
      "seam2-seed",
    );
    expect(
      Array.from<HTMLInputElement>(detail!.querySelectorAll("input")).map(
        (input) => input.value,
      ),
      "接口模型名出现在可编辑输入框里",
    ).to.not.include("seam2-seed");

    // 生成参数三项各有独立开关与数值输入，默认全部不发送、也没有预填推荐值。
    const gen = detail!.querySelector<HTMLElement>(".zah-model-detail-gen");
    expect(gen, "详情缺少生成参数分组").to.exist;
    expect(
      gen!.querySelector(".zah-model-detail-summary")?.textContent,
      "生成参数摘要不是 ADR 0002 的措辞",
    ).to.equal("未自定义（使用接口默认）");
    const sendBoxes = Array.from<HTMLInputElement>(
      gen!.querySelectorAll("input[data-gen-send]"),
    );
    expect(sendBoxes.map((box) => box.dataset.genSend)).to.deep.equal([
      "temperature",
      "top_p",
      "max_tokens",
    ]);
    expect(
      sendBoxes.every((box) => box.checked === false),
      "新模型的生成参数默认应全部不发送",
    ).to.equal(true);
    const valueInputs = Array.from<HTMLInputElement>(
      gen!.querySelectorAll("input[data-gen-value]"),
    );
    expect(valueInputs.map((input) => input.dataset.genValue)).to.deep.equal([
      "temperature",
      "top_p",
      "max_tokens",
    ]);
    expect(
      valueInputs.map((input) => input.value),
      "生成参数预填了推荐值",
    ).to.deep.equal(["", "", ""]);
    expect(
      valueInputs.every((input) => input.disabled),
      "未勾选时数值输入仍可编辑",
    ).to.equal(true);

    // 只有一条保存模型操作栏。
    const bars = detail!.querySelectorAll(".zah-save-bar");
    expect(bars, "详情有多条保存栏").to.have.lengthOf(1);
    const save = exactButton(detail!, "保存模型");
    expect(save.disabled, "没有改动时保存模型仍可点").to.equal(true);
    expect(detail!.textContent).to.contain("没有更改");
  });

  it("模型详情只提交启用的生成参数：落盘独立、摘要跟着变、请求体只含启用项", async function () {
    const other = createModel({
      modelName: "seam2-other",
      displayName: "Other",
    });
    document = upsertModel(document, profileId, other);
    probe = mountProbe(responder);

    rowAction(probe.addedRows()[0], "edit").click();
    const detail = probe.slot.querySelector<HTMLElement>(".zah-model-detail")!;
    const temperature = detail.querySelector<HTMLInputElement>(
      'input[data-gen-value="temperature"]',
    )!;
    const sendTemperature = detail.querySelector<HTMLInputElement>(
      'input[data-gen-send="temperature"]',
    )!;
    sendTemperature.checked = true;
    sendTemperature.dispatchEvent(new win.Event("change", { bubbles: true }));
    expect(temperature.disabled, "勾选后数值输入仍不可编辑").to.equal(false);
    temperature.value = "0.2";
    temperature.dispatchEvent(new win.Event("input", { bubbles: true }));
    expect(
      detail.querySelector(".zah-model-detail-summary")?.textContent,
      "勾选后摘要没有改成已启用 N 项",
    ).to.equal("已启用 1 项");
    expect(
      exactButton(detail, "保存模型").disabled,
      "改了生成参数后保存模型仍不可用",
    ).to.equal(false);
    exactButton(detail, "保存模型").click();

    await until(
      async () =>
        modelsOf(await readProfiles(), profileId).some(
          (model) =>
            model.modelName === "seam2-seed" &&
            model.generationParams?.temperature === 0.2,
        ),
      "生成参数落盘",
    );
    const saved = modelsOf(await readProfiles(), profileId);
    expect(
      saved.find((model) => model.modelName === "seam2-seed")!.generationParams,
      "落盘多带了未启用的项",
    ).to.deep.equal({ temperature: 0.2 });
    expect(
      saved.find((model) => model.modelName === "seam2-other")!
        .generationParams,
      "保存一个模型的生成参数改动了另一个模型",
    ).to.equal(undefined);

    // 重新打开：开关与数值回填已保存值，摘要读已保存参数。
    rowAction(probe.addedRows()[0], "edit").click();
    const reopened =
      probe.slot.querySelector<HTMLElement>(".zah-model-detail")!;
    expect(
      reopened.querySelector<HTMLInputElement>(
        'input[data-gen-send="temperature"]',
      )!.checked,
      "重新打开后开关没有回填",
    ).to.equal(true);
    expect(
      reopened.querySelector<HTMLInputElement>(
        'input[data-gen-value="temperature"]',
      )!.value,
    ).to.equal("0.2");
    expect(
      reopened.querySelector(".zah-model-detail-summary")?.textContent,
    ).to.equal("已启用 1 项");
    exactButton(probe.slot, "← 返回模型列表").click();

    // 模型测试用已保存的默认模型：请求体只含启用项。
    requests = [];
    rowAction(probe.addedRows()[0], "test").click();
    await until(
      () => (probe!.addedRows()[0]?.textContent ?? "").includes("测试通过"),
      "模型测试反馈",
    );
    const body = requests[0].body;
    expect(body.model).to.equal("seam2-seed");
    expect(body.temperature).to.equal(0.2);
    expect("top_p" in body, "请求体带上了未启用的 top_p").to.equal(false);
    expect("max_tokens" in body, "探针请求带上了 max_tokens").to.equal(false);
  });

  it("生成参数数值非法时留在对应字段并就近报错，不落盘", async function () {
    probe = mountProbe(responder);
    rowAction(probe.addedRows()[0], "edit").click();
    const detail = probe.slot.querySelector<HTMLElement>(".zah-model-detail")!;
    const send = detail.querySelector<HTMLInputElement>(
      'input[data-gen-send="temperature"]',
    )!;
    send.checked = true;
    send.dispatchEvent(new win.Event("change", { bubbles: true }));
    const temperature = detail.querySelector<HTMLInputElement>(
      'input[data-gen-value="temperature"]',
    )!;
    temperature.value = "2.5";
    temperature.dispatchEvent(new win.Event("input", { bubbles: true }));

    exactButton(detail, "保存模型").click();

    expect(
      probe.slot.querySelector(".zah-model-detail"),
      "校验失败后详情被关掉",
    ).to.exist;
    const error = detail.querySelector<HTMLElement>(
      '[data-gen-key="temperature"] .zah-pref-error',
    )!;
    expect(error.hidden, "非法数值没有就近报错").to.equal(false);
    expect(error.textContent).to.contain("0 到 2");
    expect(temperature.dataset.invalid, "非法字段没有标出来").to.equal("true");
    expect(
      modelsOf(await readProfiles(), profileId)[0].generationParams,
      "非法数值仍写进了落盘",
    ).to.equal(undefined);
  });

  it("参数被接口拒绝时在测试反馈处给纠偏提示，不删参不重试，也不再渲染编辑链接", async function () {
    const rejected = createModel({
      modelName: "seam2-params-rejected",
      displayName: "Rejected",
    });
    rejected.generationParams = { temperature: 0.2 };
    document = upsertModel(document, profileId, rejected);
    document = setDefaultModel(document, profileId, rejected.id);
    await writeProfiles(document);
    probe = mountProbe(responder);

    const rejectedRow = () =>
      probe!
        .addedRows()
        .find((row) => (row.textContent ?? "").includes("Rejected"))!;
    requests = [];
    rowAction(rejectedRow(), "test").click();
    await until(
      () => (rejectedRow().textContent ?? "").includes("测试失败"),
      "参数被拒绝的测试反馈",
    );

    expect(requests, "参数被拒绝后自动重试了").to.have.lengthOf(1);
    expect(requests[0].body.temperature, "静默删掉了生成参数").to.equal(0.2);
    const row = rejectedRow();
    const status = row.querySelector<HTMLElement>(".zah-model-row-status")!;
    expect(status.textContent).to.contain("服务端返回 400");
    expect(status.textContent).to.contain(
      "当前思考强度或生成参数不被接口接受，调整保存后可重新测试",
    );
    expect(
      Array.from<HTMLButtonElement>(status.querySelectorAll("button")),
      "参数不兼容时仍渲染了行内编辑链接",
    ).to.have.lengthOf(0);
    expect(row.textContent, "行里仍出现编辑链接文案").to.not.contain(
      "编辑这个模型",
    );
    expect(
      modelsOf(await readProfiles(), profileId).find(
        (model) => model.modelName === "seam2-params-rejected",
      )!.generationParams,
      "参数被拒绝后落盘被改动",
    ).to.deep.equal({ temperature: 0.2 });

    rowAction(row, "edit").click();
    const detail = probe.slot.querySelector<HTMLElement>(".zah-model-detail")!;
    expect(detail, "行内编辑没有打开模型详情").to.exist;
    expect(
      detail.querySelector<HTMLInputElement>(
        'input[data-gen-send="temperature"]',
      )!.checked,
      "详情没有带回被拒绝的那一项",
    ).to.equal(true);
    expect(requests, "打开详情就发了请求").to.have.lengthOf(1);
  });

  it("旧 schema 版本的配置文档直接丢弃，不迁移也不回写", async function () {
    const keyCipher = baseline.profiles[0].keyCipher;
    const legacy = {
      schemaVersion: 2,
      profiles: [
        {
          id: "profile-legacy",
          name: "老配置",
          baseURL: "http://127.0.0.1:8787/v1",
          keyCipher,
        },
      ],
      models: {
        "profile-legacy": [
          {
            id: "legacy-a",
            modelName: "legacy-a",
            multimodal: false,
            showReasoning: true,
            reasoningParams: { reasoning_effort: "high" },
            isDefault: true,
          },
        ],
      },
    };
    await writeJSONFileAtomic(profilesPath(), legacy);

    const loaded = await readProfiles();
    expect(loaded.profiles, "旧版本文档被当成有效配置").to.have.lengthOf(0);
    expect(loaded.schemaVersion).to.equal(3);
    expect(
      await readJSONFile(profilesPath()),
      "读旧版本文档时把原文件回写成了当前版本",
    ).to.deep.equal(legacy);

    // 未知版本不猜：当作空配置读入，不迁移也不回写原文件。
    const unknownDocument = { schemaVersion: 99, profiles: [], models: {} };
    await writeJSONFileAtomic(profilesPath(), unknownDocument);
    const unknown = await readProfiles();
    expect(unknown.profiles, "未知版本文档被当成有效配置").to.have.lengthOf(0);
    expect(unknown.schemaVersion).to.equal(3);
    expect(
      await readJSONFile(profilesPath()),
      "读未知版本文档时把原文件回写成了当前版本",
    ).to.deep.equal(unknownDocument);
  });

  it("保存模型只提交显示名、上下文窗口、能力与思考强度，供应商配置不受影响", async function () {
    const detailLog: boolean[] = [];
    probe = mountProbe(responder, { detailLog });
    const before = await readProfiles();
    const beforeProfile = before.profiles[0];
    const beforeModel = modelsOf(before, profileId)[0];

    rowAction(probe.addedRows()[0], "edit").click();
    const detail = probe.slot.querySelector<HTMLElement>(".zah-model-detail")!;
    const displayName = detail.querySelector<HTMLInputElement>(
      'input[placeholder*="侧边栏显示用"]',
    )!;
    expect(displayName, "详情缺少显示名输入框").to.exist;
    displayName.value = "改过的名字";
    displayName.dispatchEvent(new win.Event("input", { bubbles: true }));
    const contextWindow = detail.querySelector<HTMLInputElement>(
      'input[placeholder*="token 数"]',
    )!;
    contextWindow.value = "64000";
    contextWindow.dispatchEvent(new win.Event("input", { bubbles: true }));
    const multimodal = Array.from<HTMLElement>(
      detail.querySelectorAll(".zah-pref-checkbox"),
    )
      .find((label) => (label.textContent ?? "").includes("支持图片输入"))!
      .querySelector("input")!;
    multimodal.checked = false;
    multimodal.dispatchEvent(new win.Event("change", { bubbles: true }));
    const reasoning = detail.querySelector<HTMLSelectElement>("select")!;
    expect(reasoning, "详情缺少思考强度选择器").to.exist;
    reasoning.value = "low";
    reasoning.dispatchEvent(new win.Event("change", { bubbles: true }));

    expect(
      exactButton(detail, "保存模型").disabled,
      "有改动后保存模型仍不可用",
    ).to.equal(false);
    exactButton(detail, "保存模型").click();

    await until(
      async () =>
        modelsOf(await readProfiles(), profileId)[0]?.displayName ===
        "改过的名字",
      "保存模型落盘",
    );
    const after = await readProfiles();
    const afterModel = modelsOf(after, profileId)[0];
    expect(afterModel.modelName, "保存模型改了接口模型名").to.equal(
      beforeModel.modelName,
    );
    expect(afterModel.contextWindow).to.equal(64000);
    expect(afterModel.multimodal).to.equal(false);
    expect(afterModel.showReasoning).to.equal(beforeModel.showReasoning);
    expect(afterModel.reasoningEffort).to.equal("low");
    expect(afterModel.reasoningLevels).to.deep.equal(
      beforeModel.reasoningLevels,
    );
    expect(afterModel.isDefault, "保存模型改动了默认标记").to.equal(
      beforeModel.isDefault,
    );
    expect(
      modelsOf(after, profileId),
      "保存模型多出或少了模型",
    ).to.have.lengthOf(1);
    expect(after.profiles[0], "保存模型改动了供应商配置").to.deep.equal(
      beforeProfile,
    );

    await until(
      () => probe!.slot.querySelector(".zah-model-detail") === null,
      "保存模型后回到列表",
    );
    expect(detailLog, "偏好面板没有收到详情关闭").to.deep.equal([true, false]);
    const row = probe.addedRows()[0];
    expect(row.textContent, "回到列表后没有显示新显示名").to.contain(
      "改过的名字",
    );
    expect(row.textContent, "回到列表后没有显示新上下文窗口").to.contain("64K");
  });

  it("详情里无效的上下文窗口留在原页并就近报错", async function () {
    probe = mountProbe(responder);
    rowAction(probe.addedRows()[0], "edit").click();
    const detail = probe.slot.querySelector<HTMLElement>(".zah-model-detail")!;
    const contextWindow = detail.querySelector<HTMLInputElement>(
      'input[placeholder*="token 数"]',
    )!;
    contextWindow.value = "很多";
    contextWindow.dispatchEvent(new win.Event("input", { bubbles: true }));
    exactButton(detail, "保存模型").click();

    const contextError = contextWindow
      .closest(".zah-pref-field")
      ?.querySelector<HTMLElement>(".zah-pref-error");
    expect(contextError?.hidden, "上下文窗口无效时没有就近报错").to.equal(
      false,
    );
    expect(contextError!.textContent).to.contain("数字");
    expect(probe.slot.querySelector(".zah-model-detail"), "无效保存离开了详情")
      .to.exist;
    expect(
      modelsOf(await readProfiles(), profileId)[0].contextWindow,
      "无效保存仍写入了上下文窗口",
    ).to.equal(128000);
  });

  it("详情有未保存内容时返回被未保存保护拦住：取消留下，放弃修改才返回", async function () {
    probe = mountProbe(responder);
    rowAction(probe.addedRows()[0], "edit").click();
    const detail = () =>
      probe!.slot.querySelector<HTMLElement>(".zah-model-detail");
    const displayName = () =>
      detail()!.querySelector<HTMLInputElement>(
        'input[placeholder*="侧边栏显示用"]',
      )!;
    displayName().value = "没保存的名字";
    displayName().dispatchEvent(new win.Event("input", { bubbles: true }));

    const back = () =>
      win.document.getElementById("zah-model-detail-back") as HTMLButtonElement;
    back().click();
    const dialog = () =>
      probe!.slot.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog(), "详情有未保存内容时返回没有被拦住").to.exist;
    expect(dialog()!.textContent).to.contain("还有未保存的更改");
    expect(dialog()!.textContent).to.contain("正在编辑的模型还没有保存");
    const cancelChoice = dialog()!.querySelector<HTMLButtonElement>(
      '[data-choice="cancel"]',
    )!;
    expect(win.document.activeElement, "未保存保护的默认焦点不在取消").to.equal(
      cancelChoice,
    );

    cancelChoice.click();
    expect(dialog(), "点取消后确认层没有收起").to.not.exist;
    expect(detail(), "点取消后离开了详情").to.exist;
    expect(displayName().value, "点取消后未保存修改丢了").to.equal(
      "没保存的名字",
    );

    back().click();
    dialog()!
      .querySelector<HTMLButtonElement>('[data-choice="discard"]')!
      .click();
    await until(() => detail() === null, "放弃修改后回到列表");
    expect(
      modelsOf(await readProfiles(), profileId)[0].displayName,
      "放弃修改仍写入了落盘",
    ).to.equal("Seeded");

    // 「保存并继续」是另一条分支：先落盘再回到列表。
    rowAction(probe.addedRows()[0], "edit").click();
    displayName().value = "保存并继续的名字";
    displayName().dispatchEvent(new win.Event("input", { bubbles: true }));
    back().click();
    dialog()!.querySelector<HTMLButtonElement>('[data-choice="save"]')!.click();
    await until(
      async () =>
        modelsOf(await readProfiles(), profileId)[0].displayName ===
        "保存并继续的名字",
      "保存并继续落盘",
    );
    await until(() => detail() === null, "保存并继续后回到列表");
  });

  it("配置编辑器有未保存修改时，进详情先走三选一：取消留在列表，处理完才进详情", async function () {
    let editDirty = true;
    let asked = 0;
    probe = mountProbe(responder, {
      profileEditDirty: () => editDirty,
      resolveProfileEdit: async () => {
        asked += 1;
        return !editDirty;
      },
    });
    rowAction(probe.addedRows()[0], "edit").click();
    await until(() => asked === 1, "有配置的未保存修改时进详情先问三选一");
    expect(
      probe.slot.querySelector(".zah-model-detail"),
      "三选一取消后仍进入了模型详情",
    ).to.not.exist;
    expect(probe.addedRows(), "被拦住后列表不该消失").to.have.lengthOf(1);

    // 保存或放弃后未保存修改已处理：同一个入口直接进详情。
    editDirty = false;
    rowAction(probe.addedRows()[0], "edit").click();
    await until(
      () => probe!.slot.querySelector(".zah-model-detail") !== null,
      "处理完配置的未保存修改后进入模型详情",
    );
  });

  it("拉取不覆盖已添加的模型：无元数据条目不覆盖，消失的模型仍可测试", async function () {
    const before = modelsOf(await readProfiles(), profileId)[0];
    payload = OVERWRITE_PAYLOAD;
    probe = mountProbe(responder);
    probe.showView("add");
    await fetchOnce();

    const after = modelsOf(await readProfiles(), profileId)[0];
    expect(after.displayName, "拉取覆盖了显示名").to.equal(before.displayName);
    expect(after.contextWindow, "拉取覆盖了上下文窗口").to.equal(
      before.contextWindow,
    );
    expect(after.multimodal, "拉取覆盖了图片能力").to.equal(true);
    expect(after.showReasoning, "拉取覆盖了思考过程能力").to.equal(true);
    expect(after.reasoningEffort, "拉取覆盖了思考强度").to.equal("high");
    expect(after.reasoningLevels, "拉取覆盖了只读档位").to.deep.equal([
      "none",
      "low",
      "high",
      "max",
    ]);
    expect(after.modelName).to.equal("seam2-seed");

    // 模型清单里没有这个模型了：已添加视图照样列出，并且能就地测试。
    probe.showView("added");
    expect(
      probe.addedRows(),
      "模型清单消失的模型从已添加视图丢了",
    ).to.have.lengthOf(1);
    rowAction(probe.addedRows()[0], "test").click();
    await until(
      () => (probe!.addedRows()[0]?.textContent ?? "").includes("测试通过"),
      "消失的模型仍可测试",
    );
    expect(probe.addedRows()[0].textContent).to.contain("测试通过：Seeded");

    // 接口清单里已经没有的模型仍能打开详情编辑（历史数据不删除）。
    rowAction(probe.addedRows()[0], "edit").click();
    const detail = probe.slot.querySelector<HTMLElement>(".zah-model-detail");
    expect(detail, "模型清单消失的模型打不开详情").to.exist;
    expect(detail!.querySelector(".zah-model-detail-id")?.textContent).to.equal(
      "seam2-seed",
    );
    expect(
      detail!.querySelector<HTMLInputElement>(
        'input[placeholder*="侧边栏显示用"]',
      )?.value,
      "详情没有回填已保存的显示名",
    ).to.equal("Seeded");
  });

  it("拉取失败保留配置与模型，只给重新拉取，没有手输回退", async function () {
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
    await fetchOnce("拉取失败反馈");

    // 失败只出现在拉取按钮旁一处，不串到页面状态槽。
    const error = probe.fetchStatus();
    expect(error, "拉取失败没有就近提示").to.exist;
    expect(error!.hidden, "拉取失败提示被隐藏").to.equal(false);
    expect(error!.textContent).to.contain("接口地址不可用");
    expect(error!.textContent).to.contain("HTTP 404");
    expect(error!.textContent).not.to.contain(TEST_KEY);
    expect(error!.textContent, "失败态仍有手输回退").to.not.contain("手填");
    expect(error!.textContent).to.not.contain("新增模型");
    expect(
      probe.status.textContent,
      "拉取失败同时出现在页面状态槽",
    ).to.not.contain("拉取失败");
    expect(probe.slot.textContent, "失败态出现手动新增模型入口").to.not.contain(
      "新增模型",
    );
    expect(probe.checkboxes(), "拉取失败后仍渲染了模型行").to.have.lengthOf(0);
    const retry = probe.host.querySelector<HTMLButtonElement>(
      `#${FETCH_MODELS_BUTTON_ID}`,
    )!;
    expect(retry.textContent?.trim(), "失败后按钮没有变成重新拉取").to.equal(
      "重新拉取",
    );

    // 配置与模型都还在。
    expect((await readProfiles()).profiles).to.have.lengthOf(1);
    probe.showView("added");
    expect(probe.addedRows()).to.have.lengthOf(1);
  });

  it("测试动作在模型旁发非流式请求，成功与失败结果都只出现在该行", async function () {
    probe = mountProbe(responder, { now: () => 1_000 });
    rowAction(probe.addedRows()[0], "test").click();
    await until(
      () => /测试(通过|失败)/.test(probe!.addedRows()[0]?.textContent ?? ""),
      "测试结果反馈",
    );

    const rowStatus = probe
      .addedRows()[0]
      .querySelector<HTMLElement>(".zah-model-row-status");
    expect(rowStatus, "测试结果不在模型行里").to.exist;
    expect(rowStatus!.textContent).to.equal("测试通过：Seeded，耗时 0 ms");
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
      "测试没有带上已保存的思考强度",
    ).to.equal("high");
    expect(rowStatus!.textContent).not.to.contain(TEST_KEY);
  });

  it("测试失败显示 HTTP 状态与接口错误摘要，不泄露密钥", async function () {
    const failProfile = createProfile({
      name: "e2e 失败配置",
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
      rowAction(probe.addedRows()[0], "test").click();
      await until(
        () => /测试(通过|失败)/.test(probe!.addedRows()[0]?.textContent ?? ""),
        "测试失败反馈",
      );

      const rowStatus = probe
        .addedRows()[0]
        .querySelector<HTMLElement>(".zah-model-row-status")!;
      expect(rowStatus.textContent).to.equal("测试失败：服务端返回 400");
      expect(rowStatus.dataset.kind).to.equal("danger");
      expect(rowStatus.textContent).not.to.contain(TEST_KEY);
      expect(JSON.stringify(rowStatus.textContent)).not.to.contain("oskv1:");
    } finally {
      writeLastProfileId(previousLast);
      await writeProfiles(next);
      document = await readProfiles();
    }
  });

  it("有未保存修改时持续提示请求读的是已保存配置，拉取与测试仍然可用", function () {
    let dirty = true;
    probe = mountProbe(responder, { dirty: () => dirty });
    const hint = () =>
      probe!.slot.querySelector<HTMLElement>(".zah-model-dirty-hint");
    expect(hint(), "模型区缺少已保存来源提示").to.exist;
    expect(hint()!.hidden, "有未保存修改时来源提示被隐藏").to.equal(false);
    expect(hint()!.textContent).to.contain("使用已保存配置");

    probe.showView("add");
    expect(probe.fetchButton()!.disabled, "未保存时拉取按钮被禁用").to.equal(
      false,
    );
    probe.showView("added");
    expect(
      rowAction(probe.addedRows()[0], "test").disabled,
      "未保存时测试按钮被禁用",
    ).to.equal(false);

    dirty = false;
    probe.workspace.refresh();
    expect(hint()!.hidden, "没有未保存修改时仍显示来源提示").to.equal(true);
  });

  it("飞行中保存后旧保存修订号的响应静默丢弃，下一次请求用新的保存修订号落地", async function () {
    const releases: Array<() => void> = [];
    let modelsCalls = 0;
    const held: Transport = async (url, init) => {
      requests.push({
        url,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (!url.endsWith("/models")) {
        return chatResponse("OK");
      }
      modelsCalls += 1;
      if (modelsCalls === 1) {
        await new Promise<void>((resolve) => releases.push(resolve));
        return jsonResponse({
          object: "list",
          data: [{ id: "stale-model", object: "model" }],
        });
      }
      return jsonResponse(MODELS_PAYLOAD);
    };
    probe = mountProbe(held);
    probe.showView("add");
    probe.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.fetchButton()?.textContent?.trim() === "正在拉取…",
      "拉取开始",
    );

    // 飞行中保存：配置文档与保存修订号都变了。
    document = {
      ...document,
      profiles: [{ ...document.profiles[0], name: "保存后的名称" }],
    };
    revisions.bump(profileId);
    probe.workspace.refresh();

    await until(() => releases.length > 0, "旧请求已发出");
    releases.shift()!();
    await until(
      () => probe!.fetchButton()?.textContent?.trim() !== "正在拉取…",
      "旧响应结束",
    );
    expect(probe.fetchStatus()?.hidden, "旧响应报了错").to.equal(true);
    expect(probe.rows(), "旧响应污染了模型清单").to.have.lengthOf(0);
    expect(probe.status.textContent, "旧响应给出了成功提示").to.equal("");

    // 新的保存修订号的请求正常落地。
    await fetchOnce("重新拉取");
    expect(probe.rows()).to.have.lengthOf(3);
  });

  it("切换到另一配置后，旧配置的响应回到原配置而不污染当前视图", async function () {
    const other = createProfile({
      name: "另一配置",
      baseURL: "http://127.0.0.1:8787/v1",
      keyCipher: (await encryptKey(TEST_KEY)).keyCipher,
    });
    document = upsertProfile(document, other);
    const releases: Array<() => void> = [];
    let modelsCalls = 0;
    const held: Transport = async (url, init) => {
      requests.push({
        url,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (!url.endsWith("/models")) {
        return chatResponse("OK");
      }
      modelsCalls += 1;
      if (modelsCalls === 1) {
        await new Promise<void>((resolve) => releases.push(resolve));
      }
      return jsonResponse(MODELS_PAYLOAD);
    };
    let active = profileId;
    probe = mountProbe(held, { profileId: () => active });
    probe.showView("add");
    probe.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.fetchButton()?.textContent?.trim() === "正在拉取…",
      "拉取开始",
    );

    // 飞行中切到另一配置：它的拉取按钮不受原配置请求影响。
    active = other.id;
    probe.workspace.refresh();
    expect(
      probe.fetchButton()!.disabled,
      "另一个配置的拉取按钮被原配置的请求阻塞",
    ).to.equal(false);
    expect(probe.rows(), "切换后继承了原配置的模型清单").to.have.lengthOf(0);

    await until(() => releases.length > 0, "旧请求已发出");
    releases.shift()!();
    await Zotero.Promise.delay(150);
    expect(probe.fetchStatus()?.hidden, "旧配置的响应在当前视图报错").to.equal(
      true,
    );
    expect(probe.rows(), "旧配置的响应污染了当前视图").to.have.lengthOf(0);
    expect(probe.status.textContent, "旧配置的响应在当前视图给出提示").to.equal(
      "",
    );

    // 回到原配置：属于它的清单还在。
    active = profileId;
    probe.workspace.refresh();
    expect(probe.rows(), "原配置的响应没有回到原配置").to.have.lengthOf(3);
  });

  it("新建与取消创建期间，原配置的响应回到原配置且不污染新建态", async function () {
    const releases: Array<() => void> = [];
    let creating = false;
    let modelsCalls = 0;
    const held: Transport = async (url, init) => {
      requests.push({
        url,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (!url.endsWith("/models")) {
        return chatResponse("OK");
      }
      modelsCalls += 1;
      if (modelsCalls === 1) {
        await new Promise<void>((resolve) => releases.push(resolve));
      }
      return jsonResponse(MODELS_PAYLOAD);
    };
    probe = mountProbe(held, { creating: () => creating });
    probe.showView("add");
    probe.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.fetchButton()?.textContent?.trim() === "正在拉取…",
      "原配置拉取开始",
    );

    creating = true;
    probe.workspace.refresh();
    expect(
      probe.host.querySelectorAll("button"),
      "新建态渲染了模型控件",
    ).to.have.lengthOf(0);

    await until(() => releases.length > 0, "原配置请求已发出");
    releases.shift()!();
    await Zotero.Promise.delay(150);
    expect(probe.status.textContent, "新建态收到原配置的反馈").to.equal("");
    expect(
      probe.host.querySelectorAll("button"),
      "新建态被异步响应塞回控件",
    ).to.have.lengthOf(0);

    creating = false;
    probe.workspace.refresh();
    expect(probe.rows(), "取消创建后原配置的清单没有回来").to.have.lengthOf(3);
  });

  it("进行中只禁用对应的按钮：拉取时搜索、勾选、添加与测试仍可用", async function () {
    const releases: Array<() => void> = [];
    let modelsCalls = 0;
    const held: Transport = async (url, init) => {
      requests.push({
        url,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (!url.endsWith("/models")) {
        return chatResponse("OK");
      }
      modelsCalls += 1;
      if (modelsCalls === 2) {
        await new Promise<void>((resolve) => releases.push(resolve));
      }
      return jsonResponse(MODELS_PAYLOAD);
    };
    probe = mountProbe(held);
    probe.showView("add");
    await fetchOnce();
    const box = probe.checkboxes()[0];
    box.checked = true;
    box.dispatchEvent(new win.Event("change", { bubbles: true }));
    const addButton = probe.host.querySelector<HTMLButtonElement>(
      `#${ADD_MODELS_ID}`,
    )!;
    expect(addButton.disabled, "勾选后添加按钮应可用").to.equal(false);

    probe.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.fetchButton()?.textContent?.trim() === "正在拉取…",
      "第二次拉取开始",
    );
    expect(probe.fetchButton()!.disabled, "拉取中按钮没有禁用").to.equal(true);
    expect(
      probe.slot.querySelector<HTMLInputElement>(".zah-model-search")!.disabled,
      "拉取中搜索框被禁用",
    ).to.equal(false);
    expect(addButton.disabled, "拉取中添加按钮被禁用").to.equal(false);
    expect(probe.checkboxes()[0].disabled, "拉取中勾选框被禁用").to.equal(
      false,
    );
    probe.showView("added");
    expect(
      rowAction(probe.addedRows()[0], "test").disabled,
      "拉取中测试按钮被禁用",
    ).to.equal(false);

    await until(() => releases.length > 0, "第二次请求已发出");
    releases.shift()!();
    await until(
      () => probe!.fetchButton()?.textContent?.trim() !== "正在拉取…",
      "第二次拉取结束",
    );
  });

  it("测试成功后圆点转为已验证，影响请求的保存值变了才回到未验证", async function () {
    probe = mountProbe(responder, { now: () => 1_000 });
    const verifyState = () => probe!.addedRows()[0].dataset.verifyState;
    const dot = () =>
      probe!.addedRows()[0].querySelector<HTMLElement>(".zah-status-dot-wrap")!;
    expect(verifyState(), "从未测试过的默认模型不是未验证").to.equal(
      "unverified",
    );
    expect(
      dot().querySelector(".zah-dot")?.className,
      "未验证圆点带了状态修饰类",
    ).to.equal("zah-dot");
    expect(dot().title, "未验证圆点缺少悬停提示").to.contain("未验证：");

    rowAction(probe.addedRows()[0], "test").click();
    await until(
      () => (probe!.addedRows()[0]?.textContent ?? "").includes("测试通过"),
      "测试成功",
    );
    expect(verifyState(), "测试成功后圆点没有转绿").to.equal("verified");
    expect(
      dot().querySelector(".zah-dot")?.className,
      "已验证圆点没有绿色修饰类",
    ).to.equal("zah-dot zah-dot--verified");
    expect(dot().title, "已验证悬停提示没有带耗时").to.equal(
      "已验证：当前已保存配置测试通过（耗时 0 ms）",
    );
    expect(
      dot().getAttribute("aria-label"),
      "已验证圆点缺少无障碍标签",
    ).to.equal("已验证：当前已保存配置测试通过（耗时 0 ms）");

    // 只改名称：验证状态不变。
    document = {
      ...document,
      profiles: [{ ...document.profiles[0], name: "改过的名称" }],
    };
    revisions.bump(profileId);
    probe.workspace.refresh();
    expect(verifyState(), "改名后验证状态失效").to.equal("verified");

    // 改接口地址：影响请求，圆点回到灰色未验证，但测试按钮仍可用。
    document = {
      ...document,
      profiles: [
        { ...document.profiles[0], baseURL: "http://127.0.0.1:9999/v1" },
      ],
    };
    revisions.bump(profileId);
    probe.workspace.refresh();
    expect(verifyState(), "改地址保存后没有标回未验证").to.equal("unverified");
    expect(
      rowAction(probe.addedRows()[0], "test").disabled,
      "标未验证后测试按钮被禁用",
    ).to.equal(false);
  });

  it("拉取返回推理元数据时同步刷新已添加的模型档位，失效选值回退未设置", async function () {
    payload = {
      object: "list",
      data: [
        {
          id: "seam2-seed",
          display_name: "被接口改过的名字",
          supported_parameters: ["reasoning"],
          reasoning: {
            mandatory: false,
            supported_efforts: ["low", "medium"],
          },
        },
      ],
    };
    probe = mountProbe(responder);
    probe.showView("add");
    await fetchOnce();

    const [after] = modelsOf(await readProfiles(), profileId);
    expect(after.reasoningLevels, "重新拉取没有刷新档位").to.deep.equal([
      "low",
      "medium",
    ]);
    expect(after.reasoningEffort, "失效选值没有回退未设置").to.equal(undefined);
    expect(after.displayName, "同步档位时覆盖了显示名").to.equal("Seeded");
    expect(after.multimodal, "同步档位时覆盖了图片能力").to.equal(true);
  });

  it("非默认模型行也有测试入口：只测该行模型，带它自己的思考强度与生成参数", async function () {
    const extra = createModel({
      modelName: "seam2-extra",
      displayName: "Extra",
    });
    extra.reasoningLevels = ["low", "high"];
    extra.reasoningEffort = "low";
    extra.generationParams = { temperature: 0.4, max_tokens: 64 };
    document = upsertModel(document, profileId, extra);
    probe = mountProbe(responder, { now: () => 1_000 });

    const rowOf = (name: string) =>
      probe!.addedRows().find((row) => (row.textContent ?? "").includes(name))!;
    requests = [];
    rowAction(rowOf("Extra"), "test").click();
    await until(
      () => (rowOf("Extra").textContent ?? "").includes("测试通过"),
      "非默认模型的测试反馈",
    );

    expect(requests, "测试没有只发一次").to.have.lengthOf(1);
    expect(requests[0].body.model, "测试没有打到该行的模型").to.equal(
      "seam2-extra",
    );
    expect(
      requests[0].body.reasoning_effort,
      "测试没有带上该模型自己的思考强度",
    ).to.equal("low");
    expect(requests[0].body.temperature).to.equal(0.4);
    expect(requests[0].body.max_tokens, "模型测试不该发 max_tokens").to.equal(
      undefined,
    );

    const status = rowOf("Extra").querySelector<HTMLElement>(
      ".zah-model-row-status",
    );
    expect(status?.textContent, "结果没有出现在该行下方").to.equal(
      "测试通过：Extra，耗时 0 ms",
    );
    expect(status!.dataset.kind).to.equal("ok");
    expect(
      rowOf("Seeded").querySelector(".zah-model-row-status"),
      "测试结果串到了别的行",
    ).to.equal(null);
    expect(
      rowOf("Seeded").dataset.verifyState,
      "没测过的默认行被标成已验证",
    ).to.equal("unverified");
    expect(rowOf("Extra").dataset.verifyState, "测过的行圆点没有转绿").to.equal(
      "verified",
    );
    expect(probe.status.textContent, "测试结果串到了页面状态槽").to.equal("");
  });

  it("思考强度被接口拒绝时该行给出失败文案与纠偏提示，没有编辑链接", async function () {
    const rejected = createModel({
      modelName: "seam2-effort-rejected",
      displayName: "EffortRejected",
    });
    rejected.reasoningLevels = ["low", "high"];
    rejected.reasoningEffort = "high";
    document = upsertModel(document, profileId, rejected);
    probe = mountProbe(responder);

    const rowOf = () =>
      probe!
        .addedRows()
        .find((row) => (row.textContent ?? "").includes("EffortRejected"))!;
    requests = [];
    rowAction(rowOf(), "test").click();
    await until(
      () => (rowOf().textContent ?? "").includes("测试失败"),
      "思考强度被拒绝的测试反馈",
    );

    expect(requests).to.have.lengthOf(1);
    expect(requests[0].body.reasoning_effort).to.equal("high");
    const status = rowOf().querySelector<HTMLElement>(".zah-model-row-status")!;
    expect(status.dataset.kind).to.equal("danger");
    expect(status.textContent).to.contain("服务端返回 400");
    expect(status.textContent).to.contain(
      "当前思考强度或生成参数不被接口接受，调整保存后可重新测试",
    );
    expect(
      Array.from<HTMLButtonElement>(status.querySelectorAll("button")),
      "参数不兼容时仍渲染了行内编辑链接",
    ).to.have.lengthOf(0);
    expect(rowOf().textContent, "行里仍出现编辑链接文案").to.not.contain(
      "编辑这个模型",
    );
    expect(rowOf().dataset.verifyState, "失败后圆点没有转红").to.equal(
      "failed",
    );
    const dot = rowOf().querySelector<HTMLElement>(".zah-status-dot-wrap")!;
    expect(dot.querySelector(".zah-dot")?.className).to.equal(
      "zah-dot zah-dot--failed",
    );
    expect(dot.title, "失败悬停提示没有给出失败原因").to.equal(
      "测试失败：服务端返回 400",
    );
  });

  it("测试进行中：圆点转蓝、测试图标旋转且禁用，完成后回落到终态", async function () {
    const pending: Array<() => void> = [];
    const held: Transport = async (url, init) => {
      if (url.endsWith("/models")) {
        return jsonResponse(payload);
      }
      await new Promise<void>((resolve) => pending.push(resolve));
      requests.push({
        url,
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return chatResponse("OK");
    };
    probe = mountProbe(held);
    const row = () => probe!.addedRows()[0];
    expect(row().dataset.verifyState, "初始状态不是未验证").to.equal(
      "unverified",
    );

    rowAction(row(), "test").click();
    await until(() => pending.length === 1, "测试请求已发出");
    expect(row().dataset.verifyState, "测试进行中圆点没有转蓝").to.equal(
      "testing",
    );
    const dot = row().querySelector<HTMLElement>(".zah-status-dot-wrap")!;
    expect(dot.querySelector(".zah-dot")?.className).to.equal(
      "zah-dot zah-dot--testing",
    );
    expect(dot.title, "测试中悬停提示不对").to.contain("正在测试");
    expect(dot.getAttribute("aria-label"), "测试中缺少无障碍标签").to.equal(
      dot.title,
    );
    const testButton = rowAction(row(), "test");
    expect(testButton.disabled, "测试进行中测试按钮仍可点").to.equal(true);
    expect(testButton.title, "测试进行中的悬停提示不对").to.equal(
      "正在测试此模型…",
    );
    expect(
      testButton.querySelector("svg")?.getAttribute("class") ?? "",
      "测试进行中图标没有旋转态",
    ).to.contain("zah-spin");

    pending.shift()!();
    await until(
      () => row().dataset.verifyState === "verified",
      "测试完成后圆点转绿",
    );
    const done = rowAction(row(), "test");
    expect(done.disabled, "测试完成后测试按钮仍禁用").to.equal(false);
    expect(
      done.querySelector("svg")?.getAttribute("class") ?? "",
      "测试完成后图标仍带旋转态",
    ).to.not.contain("zah-spin");
    expect(done.title, "测试完成后的悬停提示不对").to.equal(
      "测试此模型（使用已保存配置）",
    );
  });

  it("改某模型的思考强度只作废该模型；改显示名与设为默认不作废；改配置地址作废全部", async function () {
    const extra = createModel({
      modelName: "seam2-extra",
      displayName: "Extra",
    });
    extra.reasoningLevels = ["low", "high"];
    extra.reasoningEffort = "low";
    document = upsertModel(document, profileId, extra);
    probe = mountProbe(responder, { now: () => 1_000 });

    const rowOf = (name: string) =>
      probe!.addedRows().find((row) => (row.textContent ?? "").includes(name))!;
    const resultOf = (name: string) =>
      rowOf(name).querySelector<HTMLElement>(".zah-model-row-status");
    const detail = () =>
      probe!.slot.querySelector<HTMLElement>(".zah-model-detail");
    const saveDetail = async (message: string) => {
      exactButton(detail()!, "保存模型").click();
      await until(() => detail() === null, message);
    };

    for (const name of ["Seeded", "Extra"]) {
      rowAction(rowOf(name), "test").click();
      await until(
        () => (rowOf(name).textContent ?? "").includes("测试通过"),
        `${name} 测试通过`,
      );
    }
    expect(
      rowOf("Seeded").dataset.verifyState,
      "测过后默认行仍标未验证",
    ).to.equal("verified");

    // 改显示名保存：影响请求的值没变，两行的结果都保留。
    rowAction(rowOf("Seeded"), "edit").click();
    const nameInput = detail()!.querySelector<HTMLInputElement>(
      'input[placeholder*="侧边栏显示用"]',
    )!;
    nameInput.value = "Seeded 改名";
    nameInput.dispatchEvent(new win.Event("input", { bubbles: true }));
    await saveDetail("改显示名后回到列表");
    expect(rowOf("Seeded 改名").textContent).to.contain("Seeded 改名");
    expect(resultOf("Seeded 改名")?.textContent, "改显示名清掉了结果").to.equal(
      "测试通过：Seeded，耗时 0 ms",
    );
    expect(
      resultOf("Extra")?.textContent,
      "改显示名清掉了别的模型的结果",
    ).to.equal("测试通过：Extra，耗时 0 ms");

    // 切换默认模型：不作废任何模型。
    rowAction(rowOf("Extra"), "default").click();
    await until(
      async () =>
        modelsOf(await readProfiles(), profileId).some(
          (model) => model.modelName === "seam2-extra" && model.isDefault,
        ),
      "设为默认落盘",
    );
    expect(
      resultOf("Seeded 改名")?.textContent,
      "切默认模型清掉了结果",
    ).to.equal("测试通过：Seeded，耗时 0 ms");
    expect(resultOf("Extra")?.textContent, "切默认模型清掉了结果").to.equal(
      "测试通过：Extra，耗时 0 ms",
    );
    expect(rowOf("Extra").dataset.verifyState, "新默认行被标回未验证").to.equal(
      "verified",
    );

    // 改一个模型的思考强度并保存：只有它回到未验证，别的模型结果保留。
    rowAction(rowOf("Seeded 改名"), "edit").click();
    const reasoning = detail()!.querySelector<HTMLSelectElement>("select")!;
    reasoning.value = "max";
    reasoning.dispatchEvent(new win.Event("change", { bubbles: true }));
    await saveDetail("改思考强度后回到列表");
    expect(resultOf("Seeded 改名"), "改思考强度后旧结果仍在").to.equal(null);
    expect(
      resultOf("Extra")?.textContent,
      "同配置其它已验证模型的结果被清掉",
    ).to.equal("测试通过：Extra，耗时 0 ms");
    expect(rowOf("Extra").dataset.verifyState, "其它模型被标回未验证").to.equal(
      "verified",
    );

    // 重新测通过后再改配置地址：该配置下全部模型的结果一并作废。
    rowAction(rowOf("Seeded 改名"), "test").click();
    await until(
      () => (rowOf("Seeded 改名").textContent ?? "").includes("测试通过"),
      "改强度后重新测试通过",
    );
    document = {
      ...document,
      profiles: [
        { ...document.profiles[0], baseURL: "http://127.0.0.1:9999/v1" },
      ],
    };
    revisions.bump(profileId);
    probe.workspace.refresh();
    expect(resultOf("Seeded 改名"), "改配置地址后旧结果仍在").to.equal(null);
    expect(resultOf("Extra"), "改配置地址后别的模型旧结果仍在").to.equal(null);
    expect(
      rowOf("Extra").dataset.verifyState,
      "改配置地址后默认模型没有标回未验证",
    ).to.equal("unverified");
  });
});
