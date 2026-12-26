// e2e S2-7.3：未识别出档位的模型手动启用思考强度 7 档 —— 编辑页开关与下拉、保存落盘与重开回填、
// 行内测试请求体发送该档位、取消勾选清空，以及重新拉取时手动状态与元数据接管的共存。
import { ADD_MODELS_ID } from "../../src/modules/prefs/modelWorkspace";
import {
  modelsOf,
  STANDARD_REASONING_LEVELS,
} from "../../src/modules/profiles/schema";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import { SavedRevisions } from "../../src/modules/prefs/savedConfig";
import {
  profilesPath,
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import { readJSONFile } from "../../src/modules/storage/file";
import type { Transport } from "../../src/modules/pipeline/transport";
import { until } from "./harness";
import {
  exactButton,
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

/** 自定义地址只返回 ID 的清单：既没有元数据，也匹配不上跨地址内置表。 */
const ID_ONLY_PAYLOAD = {
  object: "list",
  data: [{ id: "relay-unknown" }],
};

/** 同一模型的清单条目开始带推理元数据：接管手动启用的档位。 */
const METADATA_PAYLOAD = {
  object: "list",
  data: [
    {
      id: "relay-unknown",
      supported_parameters: ["reasoning"],
      reasoning: {
        mandatory: false,
        supported_efforts: ["low", "medium"],
        default_effort: "low",
      },
    },
  ],
};

/** 匹配跨地址 GPT-6 规则的仅 ID 清单：自动识别出档位，不出现手动启用开关。 */
const KNOWN_MODEL_PAYLOAD = {
  object: "list",
  data: [{ id: "openai/gpt-6.3-astra" }],
};

describe("S2-7.3 手动启用思考强度 7 档", function () {
  this.timeout(30000);

  let win: any;
  let profileId = "";
  let original: ProfilesDocument;
  let originalLastProfileId: string;
  let document: ProfilesDocument;
  let probe: ModelWorkspaceProbe | null = null;
  let requests: RecordedRequest[] = [];
  let payload: unknown = ID_ONLY_PAYLOAD;
  let revisions = new SavedRevisions();

  let responder: Transport;

  const mountProbe = (transport: Transport): ModelWorkspaceProbe =>
    mountModelWorkspaceProbe(win, {
      hostId: "zah-model-manual-probe",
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

  beforeEach(function () {
    requests = [];
    payload = ID_ONLY_PAYLOAD;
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

  const seedProfile = async (models: SeedModel[]) => {
    const seeded = await seedWorkspaceProfile("e2e 手动启用思考强度", models);
    document = seeded.document;
    profileId = seeded.profileId;
    revisions = new SavedRevisions();
  };

  const detail = () =>
    probe!.slot.querySelector<HTMLElement>(".zah-model-detail")!;

  const manualBox = (field: HTMLElement) => {
    const label = Array.from<HTMLElement>(
      field.querySelectorAll(".zah-pref-checkbox"),
    ).find((item) => (item.textContent ?? "").trim() === "手动启用思考强度");
    return (
      label?.querySelector<HTMLInputElement>("input[type=checkbox]") ?? null
    );
  };

  const toggle = (input: HTMLInputElement, checked: boolean) => {
    input.checked = checked;
    input.dispatchEvent(new win.Event("change", { bubbles: true }));
  };

  const openDetail = () => {
    rowAction(probe!.addedRows()[0], "edit").click();
    expect(detail(), "点编辑没有进入模型详情").to.exist;
  };

  const storedModel = async (modelName = "relay-unknown") =>
    modelsOf(await readProfiles(), profileId).find(
      (model) => model.modelName === modelName,
    )!;

  /** 落盘原文：绕过读盘整形，锁住保存时真正写进去的字段。 */
  const writtenModel = async (modelName = "relay-unknown") => {
    const raw = await readJSONFile<ProfilesDocument>(profilesPath());
    return modelsOf(raw!, profileId).find(
      (model) => model.modelName === modelName,
    )!;
  };

  it("仅 ID 模型：勾选手动启用后是标准 7 档下拉，选档保存落盘并在重开后回填", async function () {
    await seedProfile([{ modelName: "relay-unknown", levels: [] }]);
    probe = mountProbe(responder);
    openDetail();

    const field = reasoningField(probe!);
    const box = manualBox(field);
    expect(box, "无档位模型没有出现「手动启用思考强度」开关").to.exist;
    expect(box!.checked, "「手动启用思考强度」默认不是关闭的").to.equal(false);
    expect(field.querySelector("select"), "未勾选时仍出现档位下拉").to.equal(
      null,
    );

    toggle(box!, true);
    const select = field.querySelector<HTMLSelectElement>("select");
    expect(select, "勾选后没有展开档位下拉").to.exist;
    expect(optionValues(select!), "下拉不是未设置加标准 7 档").to.deep.equal([
      "",
      ...STANDARD_REASONING_LEVELS,
    ]);
    expect(select!.options[0].textContent, "首项不是按接口默认文案").to.equal(
      "未设置（按接口默认）",
    );
    expect(select!.value, "刚展开的下拉没有停在未设置").to.equal("");

    select!.value = "high";
    select!.dispatchEvent(new win.Event("change", { bubbles: true }));
    exactButton(detail(), "保存模型").click();
    await until(
      async () => (await storedModel())?.reasoningEffort === "high",
      "手动启用的档位落盘",
    );

    const saved = await storedModel();
    expect(saved.reasoningLevels, "读盘后的档位不是标准 7 档").to.deep.equal(
      STANDARD_REASONING_LEVELS,
    );
    expect(saved.manualReasoningEffort, "读盘后没有保留手动启用标记").to.equal(
      true,
    );
    const written = await writtenModel();
    expect(written.reasoningLevels, "落盘档位不是标准 7 档").to.deep.equal(
      STANDARD_REASONING_LEVELS,
    );
    expect(written.reasoningEffort, "落盘的思考强度不是所选档位").to.equal(
      "high",
    );
    expect(written.manualReasoningEffort, "落盘没有保留手动启用标记").to.equal(
      true,
    );
    await until(() => detail() === null, "保存模型后回到列表");

    openDetail();
    const reopenedField = reasoningField(probe!);
    const reopenedBox = manualBox(reopenedField);
    expect(
      reopenedBox?.checked,
      "重开编辑页时手动启用开关没有回填勾选",
    ).to.equal(true);
    expect(
      reopenedField.querySelector<HTMLSelectElement>("select")?.value,
      "重开编辑页时没有回填已选档位",
    ).to.equal("high");
  });

  it("手动启用并选定档位后，行内测试的请求体按顶层 reasoning_effort 发送", async function () {
    await seedProfile([
      {
        modelName: "relay-unknown",
        levels: STANDARD_REASONING_LEVELS,
        effort: "high",
        manual: true,
      },
    ]);
    probe = mountProbe(responder);

    rowAction(probe.addedRows()[0], "test").click();
    await until(
      () =>
        requests.some((request) => request.url.endsWith("/chat/completions")),
      "行内测试发出非流式请求",
    );
    const probeRequest = requests.find((request) =>
      request.url.endsWith("/chat/completions"),
    );
    expect(
      probeRequest!.body.reasoning_effort,
      "手动启用的档位没有进入探测请求体",
    ).to.equal("high");
    expect(
      "reasoning" in probeRequest!.body,
      "手动启用的档位按厂商私有对象发送了",
    ).to.equal(false);
  });

  it("取消勾选立即收起下拉并清空选值，保存后不再发送思考强度", async function () {
    await seedProfile([
      {
        modelName: "relay-unknown",
        levels: STANDARD_REASONING_LEVELS,
        effort: "high",
        manual: true,
      },
    ]);
    probe = mountProbe(responder);
    openDetail();

    const field = reasoningField(probe!);
    const box = manualBox(field);
    expect(box?.checked, "已手动启用的模型开关没有勾选").to.equal(true);
    toggle(box!, false);
    expect(
      field.querySelector("select"),
      "取消勾选后档位下拉没有收起",
    ).to.equal(null);
    exactButton(detail(), "保存模型").click();
    await until(
      async () => (await writtenModel())?.reasoningEffort === undefined,
      "取消勾选后选值落盘清空",
    );

    const written = await writtenModel();
    expect(written.reasoningLevels, "取消勾选后档位没有清空").to.deep.equal([]);
    expect(written, "取消勾选后仍留着手动启用标记").not.to.have.property(
      "manualReasoningEffort",
    );
    const saved = await storedModel();
    expect(saved, "读盘后仍留着已选强度").not.to.have.property(
      "reasoningEffort",
    );
    await until(() => detail() === null, "保存模型后回到列表");

    requests = [];
    rowAction(probe.addedRows()[0], "test").click();
    await until(
      () =>
        requests.some((request) => request.url.endsWith("/chat/completions")),
      "行内测试发出非流式请求",
    );
    const probeRequest = requests.find((request) =>
      request.url.endsWith("/chat/completions"),
    );
    expect(
      "reasoning_effort" in probeRequest!.body,
      "取消勾选后探测请求仍带了 reasoning_effort",
    ).to.equal(false);
  });

  it("重新拉取仅返回 ID 的清单：手动启用状态与已选强度原样保留", async function () {
    await seedProfile([
      {
        modelName: "relay-unknown",
        levels: STANDARD_REASONING_LEVELS,
        effort: "xhigh",
        manual: true,
      },
    ]);
    probe = mountProbe(responder);
    probe.showView("add");
    await fetchOnce(probe!, "无元数据拉取反馈");

    const after = await storedModel();
    expect(
      after.manualReasoningEffort,
      "无元数据条目清掉了手动启用标记",
    ).to.equal(true);
    expect(after.reasoningLevels, "无元数据条目覆盖了标准 7 档").to.deep.equal(
      STANDARD_REASONING_LEVELS,
    );
    expect(after.reasoningEffort, "无元数据条目清掉了已选强度").to.equal(
      "xhigh",
    );
    expect(revisions.of(profileId), "无变化的拉取仍写盘了").to.equal(0);
  });

  it("重新拉取返回推理元数据：接管为元数据档位并清掉手动启用标记，失效选值回退未设置", async function () {
    await seedProfile([
      {
        modelName: "relay-unknown",
        levels: STANDARD_REASONING_LEVELS,
        effort: "xhigh",
        manual: true,
      },
    ]);
    probe = mountProbe(responder);
    payload = METADATA_PAYLOAD;
    probe.showView("add");
    await fetchOnce(probe!, "元数据拉取反馈");
    await until(async () => {
      const model = await storedModel();
      return model?.reasoningLevels.join(",") === "low,medium";
    }, "重新拉取把手动启用的档位换成元数据档位");

    const synced = await storedModel();
    expect(synced, "元数据接管后仍留着手动启用标记").not.to.have.property(
      "manualReasoningEffort",
    );
    expect(synced.reasoningEffort, "失效的已选强度没有回退未设置").to.equal(
      undefined,
    );

    probe.showView("added");
    openDetail();
    const field = reasoningField(probe!);
    expect(manualBox(field), "元数据接管后仍出现手动启用开关").to.equal(null);
    const select = field.querySelector<HTMLSelectElement>("select");
    expect(
      optionValues(select!),
      "详情下拉没有跟着刷新为元数据档位",
    ).to.deep.equal(["", "low", "medium"]);
    expect(select!.value, "失效选值没有回退为未设置").to.equal("");
  });

  it("自动识别出档位的模型只有下拉，没有手动启用开关", async function () {
    await seedProfile([]);
    payload = KNOWN_MODEL_PAYLOAD;
    probe = mountProbe(responder);
    probe.showView("add");
    await fetchOnce(probe!, "跨地址档位拉取反馈");

    const box = probe.checkboxes()[0];
    box.checked = true;
    box.dispatchEvent(new win.Event("change", { bubbles: true }));
    probe.click(ADD_MODELS_ID);
    await until(
      () => probe!.addedRows().length === 1,
      "勾选添加后进入已添加视图",
    );

    rowAction(probe.addedRows()[0], "edit").click();
    expect(detail(), "点编辑没有进入模型详情").to.exist;
    const field = reasoningField(probe!);
    expect(
      manualBox(field),
      "自动识别出档位的模型也出现了手动启用开关",
    ).to.equal(null);
    expect(
      optionValues(field.querySelector<HTMLSelectElement>("select")!),
      "自动识别出档位的下拉不是跨地址匹配结果",
    ).to.deep.equal(["", "low", "medium", "high", "xhigh"]);
  });
});
