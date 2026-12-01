// Seam 2a：真实 Zotero 内验证模型拉取、勾选添加、去重、元数据与连接测试反馈。
// 真实偏好面板渲染、重启与密钥库故障需手工核对，见 docs/agents/seam2-runbook.md。
import {
  ADD_MODELS_ID,
  DIAGNOSTICS_STATUS_ID,
  FETCH_FALLBACK_HINT,
  FETCH_MODELS_BUTTON_ID,
  mountDiagnostics,
  TEST_CONNECTION_BUTTON_ID,
} from "../../src/modules/prefs/diagnostics";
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

function chatResponse(content: string): Response {
  return new Response(
    JSON.stringify({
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
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

interface Probe {
  host: HTMLElement;
  status: HTMLElement;
  checkboxes(): HTMLInputElement[];
  click(id: string): void;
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

describe("模型拉取与连接测试（Seam 2a）", function () {
  this.timeout(30000);

  let win: any;
  let profileId = "";
  let original: ProfilesDocument;
  let originalLastProfileId: string;
  let probe: Probe | null = null;
  let requests: Array<{ url: string; body: any }> = [];

  const responder: Transport = async (url, init) => {
    requests.push({
      url,
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    });
    if (url.endsWith("/models")) {
      return new Response(JSON.stringify(MODELS_PAYLOAD), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.endsWith("/chat/completions")) {
      const body = requests[requests.length - 1].body;
      if (body?.model === "seam2-fail") {
        return new Response(
          JSON.stringify({ error: { message: "invalid_request_error" } }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      }
      return chatResponse("OK");
    }
    return new Response("not found", { status: 404 });
  };

  const mountProbe = (
    transport: Transport,
    options: { now?: () => number; profileId?: () => string } = {},
  ): Probe => {
    const doc: Document = win.document;
    const host = doc.createElement("div");
    host.id = "zah-diagnostics-probe";

    const actions = doc.createElement("div");
    actions.className = "zah-pref-actions";
    const fetchButton = doc.createElement("button");
    fetchButton.id = FETCH_MODELS_BUTTON_ID;
    fetchButton.type = "button";
    fetchButton.textContent = "从接口拉取模型";
    const testButton = doc.createElement("button");
    testButton.id = TEST_CONNECTION_BUTTON_ID;
    testButton.type = "button";
    testButton.textContent = "测试连接";
    actions.append(fetchButton, testButton);

    const status = doc.createElement("div");
    status.id = DIAGNOSTICS_STATUS_ID;
    status.className = "zah-pref-status";
    status.setAttribute("role", "status");
    host.append(actions, status);
    doc.documentElement.append(host);

    mountDiagnostics(win as Window, {
      profileId: options.profileId ?? (() => profileId),
      transport,
      now: options.now,
    });

    const added = doc.getElementById(ADD_MODELS_ID) as HTMLButtonElement;
    added.setAttribute("data-zah", "add-models");

    return {
      host,
      status,
      checkboxes: () =>
        Array.from(
          host.querySelectorAll("input[type=checkbox]"),
        ) as HTMLInputElement[],
      click: (id: string) => {
        const button = doc.getElementById(id) as HTMLButtonElement;
        button.click();
      },
      remove: () => {
        host.remove();
        added.remove();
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
    });
    let document = upsertProfile(emptyProfilesDocument(), profile);
    document = upsertModel(document, profile.id, seed);
    document = setDefaultModel(document, profile.id, seed.id);
    await writeProfiles(document);
    writeLastProfileId(profile.id);
    profileId = profile.id;
  });

  after(async function () {
    if (probe) {
      probe.remove();
      probe = null;
    }
    await writeProfiles(original);
    writeLastProfileId(originalLastProfileId);
  });

  beforeEach(function () {
    requests = [];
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

  it("按元数据拉取模型并提示显示名、窗口、多模态与可用思考档位", async function () {
    probe = mountProbe(responder);
    probe.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.status.textContent!.startsWith("拉取到"),
      "拉取反馈",
    );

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

    const hints = probe.host.textContent ?? "";
    expect(hints).to.contain("Seam2 Echo");
    expect(hints).to.contain("seam2-echo");
    expect(hints).to.contain("8K");
    expect(hints).to.contain("图片");
    expect(hints).to.contain("思考");
    expect(hints).to.contain("仅 ID · 能力未知");
    expect(hints).not.to.contain("（不自动填写）");
    expect(hints).not.to.contain("不支持图片");
    expect(hints).not.to.contain("无思考");

    const rows = Array.from(
      probe.host.querySelectorAll<HTMLElement>(".zah-model-row"),
    );
    const hovers = rows.map((row) => row.title);
    expect(hovers[0]).to.contain("接口模型名 seam2-echo");
    expect(hovers[0]).to.contain("上下文窗口 8192 tokens");
    expect(hovers[0]).to.contain("支持图片输入");
    expect(hovers[0]).to.contain("可用思考档位 low / medium / high");
    expect(hovers[2]).to.contain("接口模型名 bare-model");
    expect(hovers[2]).to.contain("接口只返回 ID，能力按默认值处理");
    expect(hovers.join(" ")).not.to.contain("（不自动填写）");
  });

  it("接口不提供 /models 时提示手填模型名的兜底路径", async function () {
    const notFound: Transport = async () =>
      new Response(JSON.stringify({ error: { message: "not found" } }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    probe = mountProbe(notFound);
    probe.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.status.textContent!.startsWith("拉取失败"),
      "拉取失败反馈",
    );

    expect(probe.status.textContent).to.contain("接口地址不可用");
    expect(probe.status.textContent).to.contain("HTTP 404");
    expect(probe.status.textContent).to.contain(FETCH_FALLBACK_HINT);
    expect(probe.status.textContent).not.to.contain(TEST_KEY);
    expect(probe.checkboxes(), "拉取失败后仍渲染了模型行").to.have.length(0);
  });

  it("勾选添加后填入元数据、不预填思考参数，重复拉取不再重复创建", async function () {
    probe = mountProbe(responder);
    probe.click(FETCH_MODELS_BUTTON_ID);
    await until(() => probe!.checkboxes().length === 3, "模型勾选列表");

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
    ).to.deep.equal(["seam2-seed"]);

    probe.click(FETCH_MODELS_BUTTON_ID);
    await until(
      () => probe!.status.textContent!.startsWith("拉取到 3 个模型，其中"),
      "第二次拉取反馈",
    );
    expect(probe.status.textContent).to.equal(
      "拉取到 3 个模型，其中 3 个已添加",
    );
    expect(probe.checkboxes().every((box) => box.disabled)).to.equal(true);

    for (const box of probe.checkboxes()) {
      box.checked = true;
      box.dispatchEvent(new win.Event("change"));
    }
    probe.click(ADD_MODELS_ID);
    await until(
      () => probe!.status.textContent!.startsWith("没有新增模型"),
      "去重反馈",
    );
    expect(probe.status.textContent).to.equal("没有新增模型，3 个已存在");
    expect(modelsOf(await readProfiles(), profileId)).to.have.lengthOf(4);
  });

  it("连接测试发非流式只回复 OK 的请求，成功显示模型名与耗时", async function () {
    probe = mountProbe(responder, { now: () => 1_000 });
    probe.click(TEST_CONNECTION_BUTTON_ID);
    await until(
      () => probe!.status.textContent!.startsWith("连接"),
      "连接受理反馈",
    );

    expect(probe.status.textContent).to.equal("连接成功：Seeded，耗时 0 ms");
    expect(probe.status.dataset.kind).to.equal("ok");
    const [request] = requests;
    expect(request.url).to.equal("http://127.0.0.1:8787/v1/chat/completions");
    expect(request.body.model).to.equal("seam2-seed");
    expect(request.body.stream).to.equal(false);
    expect(request.body.stream_options).to.equal(undefined);
    expect(request.body.max_tokens).to.equal(undefined);
    expect(request.body.messages).to.have.lengthOf(1);
    expect(request.body.messages[0].content).to.contain("OK");
    expect(probe.status.textContent).not.to.contain(TEST_KEY);
  });

  it("连接失败显示 HTTP 状态与接口错误摘要，不泄露密钥", async function () {
    const failProfile = createProfile({
      name: "Seam2 失败配置",
      baseURL: "http://127.0.0.1:8787/v1",
      keyCipher: (await encryptKey(TEST_KEY)).keyCipher,
    });
    const document = await readProfiles();
    let next = upsertProfile(document, failProfile);
    const failModel = createModel({ modelName: "seam2-fail" });
    next = upsertModel(next, failProfile.id, failModel);
    next = setDefaultModel(next, failProfile.id, failModel.id);
    await writeProfiles(next);
    const previousLast = readLastProfileId();
    writeLastProfileId(failProfile.id);

    try {
      probe = mountProbe(responder, { profileId: () => failProfile.id });
      probe.click(TEST_CONNECTION_BUTTON_ID);
      await until(
        () => probe!.status.textContent!.startsWith("连接"),
        "连接失败反馈",
      );

      expect(probe.status.textContent).to.equal("连接失败：服务端返回 400");
      expect(probe.status.dataset.kind).to.equal("danger");
      expect(probe.status.textContent).not.to.contain(TEST_KEY);
      expect(JSON.stringify(probe.status.textContent)).not.to.contain("oskv1:");
    } finally {
      writeLastProfileId(previousLast);
      await writeProfiles(document);
    }
  });

  it("没有可用模型配置时给出偏好面板引导，不发请求", async function () {
    probe = mountProbe(responder, { profileId: () => "profile-已删除" });
    await writeProfiles(emptyProfilesDocument());
    writeLastProfileId("profile-已删除");

    probe.click(TEST_CONNECTION_BUTTON_ID);
    await until(() => Boolean(probe!.status.textContent), "引导反馈");

    expect(probe.status.textContent).to.equal(
      "尚未配置模型：请先新建供应商配置、填写接口地址与密钥，保存后添加模型",
    );
    expect(requests).to.have.lengthOf(0);
  });

  describe("需手工验收（Seam 2b）", function () {
    it("重启 Zotero 后偏好面板仍显示已拉取的模型", function () {
      this.skip();
    });

    it("系统密钥库不可用时拉取与连接测试提示重新输入密钥", function () {
      this.skip();
    });
  });
});
