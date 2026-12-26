// e2e S2-7.2：思考强度清单元数据与重新拉取同步 —— OpenRouter 形状清单的档位进清单提示与编辑页下拉、
// 仅 ID 清单按归一化模型名跨地址匹配、重新拉取刷新模型档位并在选值失效时回退未设置。
import { ADD_MODELS_ID } from "../../src/modules/prefs/modelWorkspace";
import { modelsOf } from "../../src/modules/profiles/schema";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import { SavedRevisions } from "../../src/modules/prefs/savedConfig";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import type { Transport } from "../../src/modules/pipeline/transport";
import { until } from "./harness";
import {
  fetchOnce,
  mountModelWorkspaceProbe,
  optionValues,
  reasoningField,
  rowAction,
  seedWorkspaceProfile,
  workspaceTransport,
} from "./modelWorkspaceProbe";
import type {
  ModelWorkspaceProbe,
  RecordedRequest,
  SeedModel,
} from "./modelWorkspaceProbe";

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

/** LiteLLM 形状：档位在 `model_info` 子对象里，`/v1/models` 是否带出这两个字段不保证。 */
const LITELLM_PAYLOAD = {
  object: "list",
  data: [
    {
      id: "litellm-relay-model",
      model_info: {
        supported_reasoning_levels: ["max", "high", "low"],
        default_reasoning_level: "high",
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

describe("S2-7.2 思考强度清单同步", function () {
  this.timeout(30000);

  let win: any;
  let profileId = "";
  let original: ProfilesDocument;
  let originalLastProfileId: string;
  let document: ProfilesDocument;
  let probe: ModelWorkspaceProbe | null = null;
  let requests: RecordedRequest[] = [];
  let payload: unknown = OPENROUTER_PAYLOAD;
  let revisions = new SavedRevisions();

  let responder: Transport;

  const mountProbe = (transport: Transport): ModelWorkspaceProbe =>
    mountModelWorkspaceProbe(win, {
      hostId: "zah-model-sync-probe",
      transport,
      profileId: () => profileId,
      document: () => document,
      revisions,
      onDocumentChanged: (next, changedProfileId) => {
        document = next;
        revisions.bump(changedProfileId);
      },
    });

  before(async function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    original = await readProfiles();
    originalLastProfileId = readLastProfileId();
    responder = workspaceTransport({
      requests: () => requests,
      payload: () => payload,
    });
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
  const seedProfile = async (models: SeedModel[]) => {
    const seeded = await seedWorkspaceProfile("e2e 清单元数据", models);
    document = seeded.document;
    profileId = seeded.profileId;
    revisions = new SavedRevisions();
  };

  const detailSelect = () =>
    probe!.slot.querySelector<HTMLSelectElement>(".zah-model-detail select")!;

  it("拉取 OpenRouter 形状清单：清单提示带档位，添加后下拉是接口声明的档位与首项文案", async function () {
    await seedProfile([]);
    probe = mountProbe(responder);
    probe.showView("add");
    await fetchOnce(probe!);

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

    rowAction(probe.addedRows()[0], "edit").click();
    expect(
      probe.slot.querySelector(".zah-model-detail"),
      "点编辑没有进入模型详情",
    ).to.exist;
    const select = detailSelect();
    expect(optionValues(select), "下拉选项不是接口声明的档位").to.deep.equal([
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
    const field = reasoningField(probe!);
    expect(
      field.querySelector(".zah-pref-hint"),
      "思考强度下拉框下方仍有冗余提示行",
    ).to.not.exist;
    expect(field.textContent, "思考强度字段仍有默认提示文案").to.not.contain(
      "未选择思考强度",
    );
    expect(field.textContent).to.not.contain("按接口默认的");
  });

  it("拉取 LiteLLM 形状清单：model_info 里的档位进清单提示，添加后下拉是接口声明的档位", async function () {
    await seedProfile([]);
    payload = LITELLM_PAYLOAD;
    probe = mountProbe(responder);
    probe.showView("add");
    await fetchOnce(probe!);

    const rows = probe.rows();
    expect(rows, "清单没有渲染 LiteLLM 模型").to.have.lengthOf(1);
    expect(rows[0].title, "清单悬停提示没有列出可用思考强度").to.contain(
      "可用思考强度 max / high / low，接口默认 high",
    );

    const box = probe.checkboxes()[0];
    box.checked = true;
    box.dispatchEvent(new win.Event("change", { bubbles: true }));
    probe.click(ADD_MODELS_ID);
    await until(
      () => probe!.addedRows().length === 1,
      "勾选添加后进入已添加视图",
    );

    rowAction(probe.addedRows()[0], "edit").click();
    expect(
      probe.slot.querySelector(".zah-model-detail"),
      "点编辑没有进入模型详情",
    ).to.exist;
    expect(
      optionValues(detailSelect()),
      "下拉选项不是接口声明的档位",
    ).to.deep.equal(["", "max", "high", "low"]);
  });

  it("仅 ID 清单在自定义地址下按归一化模型名匹配 GPT-6 档位", async function () {
    await seedProfile([]);
    payload = ID_ONLY_PAYLOAD;
    probe = mountProbe(responder);
    probe.showView("add");
    await fetchOnce(probe!);

    const box = probe.checkboxes()[0];
    box.checked = true;
    box.dispatchEvent(new win.Event("change", { bubbles: true }));
    probe.click(ADD_MODELS_ID);
    await until(
      () => probe!.addedRows().length === 1,
      "勾选添加后进入已添加视图",
    );

    rowAction(probe.addedRows()[0], "edit").click();
    expect(
      optionValues(detailSelect()),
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
    const verifyState = () => probe!.addedRows()[0].dataset.verifyState;

    rowAction(probe.addedRows()[0], "test").click();
    await until(
      () => (probe!.addedRows()[0]?.textContent ?? "").includes("测试通过"),
      "测试成功",
    );
    expect(verifyState(), "测试通过后默认模型仍标未验证").to.equal("verified");

    payload = NARROWED_PAYLOAD;
    probe.showView("add");
    await fetchOnce(probe!, "重新拉取反馈");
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
      () => probe!.addedRows()[0]?.dataset.verifyState === "unverified",
      "选值失效后没有作废验证状态",
    );
    expect(
      probe!.addedRows()[0].textContent,
      "选值失效后旧测试结果仍显示",
    ).to.not.contain("测试通过");

    rowAction(probe.addedRows()[0], "edit").click();
    expect(
      optionValues(detailSelect()),
      "详情下拉没有跟着刷新档位",
    ).to.deep.equal(["", "low", "medium"]);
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
    await fetchOnce(probe!, "无元数据拉取反馈");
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
