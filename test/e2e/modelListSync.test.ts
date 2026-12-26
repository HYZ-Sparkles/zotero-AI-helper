// e2e S2-7.2：思考强度清单元数据与重新拉取同步 —— OpenRouter 形状清单的档位进清单提示与编辑页下拉、
// 仅 ID 清单按归一化模型名跨地址匹配、重新拉取刷新模型档位并在选值失效时回退未设置。
import {
  ADD_MODELS_ID,
  FETCH_MODELS_BUTTON_ID,
  MODEL_TEST_STATUS_ID,
  MODEL_VIEW_ADDED_ID,
  MODEL_VIEW_LIST_ID,
  mountModelWorkspace,
} from "../../src/modules/prefs/modelWorkspace";
import type { ModelWorkspaceHost } from "../../src/modules/prefs/modelWorkspace";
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
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import type { Transport } from "../../src/modules/pipeline/transport";
import { until } from "./harness";

const TEST_KEY = "sk-seam2-seam2-test-key";
const XHTML_NS = "http://www.w3.org/1999/xhtml";

/** 2026-12-26 的 OpenRouter 真实响应形状：强制推理、档位数组与默认档位。 */
const OPENROUTER_PAYLOAD = {
  object: "list",
  data: [
    {
      id: "deepseek/deepseek-flash",
      supported_parameters: ["temperature", "reasoning"],
      reasoning: {
        mandatory: true,
        default_enabled: true,
        persistent: true,
        supported_efforts: ["max", "xhigh", "high", "medium", "low"],
        default_effort: "medium",
      },
    },
  ],
};

/** 只返回 ID 的清单：自定义地址下靠归一化后的模型名匹配 GPT-6 规则。 */
const ID_ONLY_PAYLOAD = {
  object: "list",
  data: [{ id: "openai/gpt-6.3-astra-20261211" }],
};

/** 重新拉取时给同一模型返回更窄的档位，让已选强度失效。 */
const NARROWED_PAYLOAD = {
  object: "list",
  data: [
    {
      id: "openai/gpt-6.3-astra-20261211",
      supported_parameters: ["reasoning"],
      reasoning: {
        mandatory: false,
        supported_efforts: ["low", "medium"],
        default_effort: "low",
      },
    },
  ],
};

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function chatResponse(): Response {
  return jsonResponse({
    id: "chatcmpl-sync",
    object: "chat.completion",
    model: "openai/gpt-6.3-astra-20261211",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: "OK" },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
  });
}

function exactButton(root: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from<HTMLButtonElement>(
    root.querySelectorAll("button"),
  ).find((button) => (button.textContent ?? "").trim() === text);
  expect(found, `缺少「${text}」按钮`).to.exist;
  return found!;
}

interface Probe {
  slot: HTMLElement;
  status: HTMLElement;
  rows(): HTMLElement[];
  addedRows(): HTMLElement[];
  checkboxes(): HTMLInputElement[];
  fetchButton(): HTMLButtonElement | null;
  click(id: string): void;
  showView(view: "added" | "add"): void;
  remove(): void;
}

describe("S2-7.2 思考强度清单同步", function () {
  this.timeout(30000);

  let win: any;
  let profileId = "";
  let original: ProfilesDocument;
  let originalLastProfileId: string;
  let document: ProfilesDocument;
  let probe: Probe | null = null;
  let requests: Array<{ url: string; body: any }> = [];
  let payload: unknown = OPENROUTER_PAYLOAD;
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
      return chatResponse();
    }
    return new Response("not found", { status: 404 });
  };

  const mountProbe = (transport: Transport): Probe => {
    const doc: Document = win.document;
    const host = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    host.id = "zah-model-sync-probe";
    const slot = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    slot.id = "zah-models-slot";
    const status = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
    status.id = MODEL_TEST_STATUS_ID;
    status.className = "zah-pref-status";
    status.setAttribute("role", "status");
    host.append(slot, status);
    doc.documentElement!.append(host);

    const workspaceHost: ModelWorkspaceHost = {
      profileId: () => profileId,
      creating: () => false,
      document: () => document,
      dirty: () => false,
      revisions,
      onDocumentChanged: (next, changedProfileId) => {
        document = next;
        revisions.bump(changedProfileId);
      },
      transport,
    };
    const workspace = mountModelWorkspace(win as Window, workspaceHost);
    const viewButton = (id: string) =>
      doc.getElementById(id) as HTMLButtonElement | null;

    return {
      slot,
      status,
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
  });

  after(async function () {
    probe?.remove();
    probe = null;
    await writeProfiles(original);
    writeLastProfileId(originalLastProfileId);
  });

  beforeEach(async function () {
    requests = [];
    payload = OPENROUTER_PAYLOAD;
    revisions = new SavedRevisions();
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

  /** 空配置起步：清单里还没有已添加的模型，第一次拉取后直接进添加视图。 */
  const seedProfile = async (
    models: Array<{ modelName: string; levels: string[]; effort?: string }>,
  ) => {
    const profile = createProfile({
      name: "e2e 清单元数据",
      baseURL: "http://127.0.0.1:8787/v1",
      keyCipher: (await encryptKey(TEST_KEY)).keyCipher,
    });
    let next = upsertProfile(emptyProfilesDocument(), profile);
    for (const item of models) {
      const model = createModel({
        modelName: item.modelName,
        multimodal: false,
      });
      model.reasoningLevels = item.levels;
      if (item.effort) {
        model.reasoningEffort = item.effort;
      }
      next = upsertModel(next, profile.id, model);
      next = setDefaultModel(next, profile.id, model.id);
    }
    await writeProfiles(next);
    writeLastProfileId(profile.id);
    document = next;
    profileId = profile.id;
    revisions = new SavedRevisions();
  };

  const fetchOnce = async (message = "拉取反馈") => {
    probe!.status.textContent = "";
    probe!.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.fetchButton()?.textContent?.trim() !== "正在拉取…",
      message,
    );
  };

  const detailSelect = () =>
    probe!.slot.querySelector<HTMLSelectElement>(".zah-model-detail select")!;

  const optionsOf = (select: HTMLSelectElement) =>
    (Array.from(select.options) as HTMLOptionElement[]).map(
      (option) => option.value,
    );

  const reasoningField = () => {
    const fields = Array.from<HTMLElement>(
      probe!.slot.querySelectorAll(".zah-model-detail .zah-pref-field"),
    );
    const found = fields.find(
      (item) =>
        item.querySelector(".zah-pref-label > span")?.textContent ===
        "思考强度",
    );
    expect(found, "编辑页没有思考强度字段").to.exist;
    return found!;
  };

  it("拉取 OpenRouter 形状清单：清单提示带档位，添加后下拉是接口声明的档位与首项文案", async function () {
    await seedProfile([]);
    probe = mountProbe(responder);
    probe.showView("add");
    await fetchOnce();

    const rows = probe.rows();
    expect(rows, "清单没有渲染 OpenRouter 模型").to.have.lengthOf(1);
    expect(rows[0].title, "清单悬停提示没有列出可用思考强度").to.contain(
      "可用思考强度 max / xhigh / high / medium / low，接口默认 medium",
    );

    const box = probe.checkboxes()[0];
    box.checked = true;
    box.dispatchEvent(new win.Event("change", { bubbles: true }));
    probe.click(ADD_MODELS_ID);
    await until(
      () => probe!.addedRows().length === 1,
      "勾选添加后进入已添加视图",
    );

    exactButton(probe.addedRows()[0], "编辑").click();
    expect(
      probe.slot.querySelector(".zah-model-detail"),
      "点编辑没有进入模型详情",
    ).to.exist;
    const select = detailSelect();
    expect(optionsOf(select), "下拉选项不是接口声明的档位").to.deep.equal([
      "",
      "max",
      "xhigh",
      "high",
      "medium",
      "low",
    ]);
    expect(select.options[0].textContent, "首项不是按接口默认文案").to.equal(
      "未设置（按接口默认）",
    );
    const field = reasoningField();
    expect(
      field.querySelector(".zah-pref-hint"),
      "思考强度下拉框下方仍有冗余提示行",
    ).to.not.exist;
    expect(field.textContent, "思考强度字段仍有默认提示文案").to.not.contain(
      "未选择思考强度",
    );
    expect(field.textContent).to.not.contain("按接口默认的");
  });

  it("仅 ID 清单在自定义地址下按归一化模型名匹配 GPT-6 档位", async function () {
    await seedProfile([]);
    payload = ID_ONLY_PAYLOAD;
    probe = mountProbe(responder);
    probe.showView("add");
    await fetchOnce();

    const box = probe.checkboxes()[0];
    box.checked = true;
    box.dispatchEvent(new win.Event("change", { bubbles: true }));
    probe.click(ADD_MODELS_ID);
    await until(
      () => probe!.addedRows().length === 1,
      "勾选添加后进入已添加视图",
    );

    exactButton(probe.addedRows()[0], "编辑").click();
    expect(
      optionsOf(detailSelect()),
      "仅 ID 清单没有匹配到跨地址档位",
    ).to.deep.equal(["", "low", "medium", "high", "xhigh"]);
  });

  it("重新拉取返回新元数据：档位刷新，失效选值回退未设置并作废验证状态", async function () {
    await seedProfile([
      {
        modelName: "openai/gpt-6.3-astra-20261211",
        levels: ["low", "medium", "high", "xhigh"],
        effort: "xhigh",
      },
    ]);
    probe = mountProbe(responder);
    const badges = () =>
      Array.from<HTMLElement>(
        probe!.addedRows()[0].querySelectorAll(".zah-badge"),
      ).map((badge) => (badge.textContent ?? "").trim());

    exactButton(probe.addedRows()[0], "测试").click();
    await until(
      () => (probe!.addedRows()[0]?.textContent ?? "").includes("测试通过"),
      "测试成功",
    );
    expect(badges(), "测试通过后默认模型仍标未验证").to.not.include("未验证");

    payload = NARROWED_PAYLOAD;
    probe.showView("add");
    await fetchOnce("重新拉取反馈");
    await until(async () => {
      const [model] = modelsOf(await readProfiles(), profileId);
      return model?.reasoningLevels.join(",") === "low,medium";
    }, "重新拉取把已添加的模型档位刷新并落盘");

    const [synced] = modelsOf(await readProfiles(), profileId);
    expect(
      synced.reasoningEffort,
      "失效的已选思考强度没有回退为未设置",
    ).to.equal(undefined);

    probe.showView("added");
    await until(
      () => (probe!.addedRows()[0]?.textContent ?? "").includes("未验证"),
      "选值失效后没有作废验证状态",
    );
    expect(
      probe!.addedRows()[0].textContent,
      "选值失效后旧测试结果仍显示",
    ).to.not.contain("测试通过");

    exactButton(probe.addedRows()[0], "编辑").click();
    expect(optionsOf(detailSelect()), "详情下拉没有跟着刷新档位").to.deep.equal(
      ["", "low", "medium"],
    );
    expect(detailSelect().value, "失效选值没有回退为未设置").to.equal("");
  });

  it("重新拉取仍只返回 ID：已添加的模型档位与已选强度原样不动", async function () {
    await seedProfile([
      {
        modelName: "openai/gpt-6.3-astra-20261211",
        levels: ["low", "medium", "high", "xhigh"],
        effort: "xhigh",
      },
    ]);
    probe = mountProbe(responder);
    payload = ID_ONLY_PAYLOAD;
    probe.showView("add");
    await fetchOnce("无元数据拉取反馈");
    await until(
      () => probe!.fetchButton()?.textContent?.trim() === "重新拉取",
      "无元数据拉取结束",
    );

    const [after] = modelsOf(await readProfiles(), profileId);
    expect(after.reasoningLevels, "无元数据条目覆盖了已添加档位").to.deep.equal(
      ["low", "medium", "high", "xhigh"],
    );
    expect(after.reasoningEffort, "无元数据条目清掉了已选强度").to.equal(
      "xhigh",
    );
    expect(revisions.of(profileId), "无变化的拉取仍写盘了").to.equal(0);
  });
});
