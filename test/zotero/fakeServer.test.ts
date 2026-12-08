// S2-1：偏好面板与侧边栏打同一个 node 侧假服务（scripts/e2e.mjs 起的 127.0.0.1:8977），
// 证明切换模型后重问换了模型、标记句分派，以及真实流里的思考过程条。全程真 HTTP，不注入 transport。
import {
  conversationFilePath,
  loadConversationDocument,
} from "../../src/modules/conversation/store";
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
  modelsOf,
  setDefaultModel,
  upsertModel,
  upsertProfile,
  type ProfilesDocument,
} from "../../src/modules/profiles/schema";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import { mountSidebar, type SidebarHandle } from "../../src/modules/ui/sidebar";
import {
  DEFAULT_ANSWER_TEXT,
  MARKER_ANSWERS,
  MODEL_ANSWERS,
  REASONING_CONTENT_ROUTE,
  REASONING_ROUTE,
} from "../../scripts/answerServerFixtures.mjs";
import { ANSWER_SERVER_PORT } from "../../scripts/answerServerPort.mjs";
import { until } from "./harness";
import { createSidebarHost } from "./sidebarHost";

const TEST_KEY = "sk-seam2-seam2-test-key";
const ANSWER_BASE_URL = `http://127.0.0.1:${ANSWER_SERVER_PORT}/v1`;
const PROFILE_NAME = "node 假服务";
const MARKER = "标记句·结论";

function trySilently(action: () => void): void {
  try {
    action();
  } catch {
    return;
  }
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

function textInput(
  root: ParentNode,
  placeholderPart: string,
): HTMLInputElement {
  const found = Array.from<HTMLInputElement>(
    root.querySelectorAll("input[type=text]"),
  ).find((input) => (input.placeholder ?? "").includes(placeholderPart));
  expect(found, `缺少 placeholder 含「${placeholderPart}」的输入框`).to.exist;
  return found!;
}

/** 侧边栏探针：与真 section 的模板结构一致（对话区 + 输入区）。 */
function sidebarMarkup(doc: Document): HTMLElement {
  const host = createSidebarHost(doc);
  const wrap = doc.createElement("div");
  wrap.className = "zah-thread-wrap";
  const thread = doc.createElement("div");
  thread.className = "zah-thread";
  thread.setAttribute("data-zah", "thread");
  wrap.append(thread);
  const composer = doc.createElement("div");
  composer.className = "zah-composer";
  composer.setAttribute("data-zah", "composer");
  host.append(wrap, composer);
  doc.documentElement!.append(host);
  return host;
}

function sendQuestion(host: HTMLElement, win: any, text: string): void {
  const textarea = host.querySelector<HTMLTextAreaElement>(".zah-textarea");
  expect(textarea, "输入区缺少 textarea").to.exist;
  textarea!.value = text;
  textarea!.dispatchEvent(new win.Event("input", { bubbles: true }));
  const send = host.querySelector<HTMLButtonElement>(".zah-send");
  expect(send, "输入区缺少发送按钮").to.exist;
  send!.click();
}

function answerTexts(host: HTMLElement): string[] {
  return Array.from<Element>(host.querySelectorAll(".zah-answer-body")).map(
    (body) => body.textContent?.trim() ?? "",
  );
}

/** 回答块在提问时就已上屏，等到第 count 块有正文才算这一轮到齐。 */
async function untilAnswer(
  host: HTMLElement,
  count: number,
  message: string,
): Promise<void> {
  await until(
    () => {
      const texts = answerTexts(host);
      return texts.length === count && (texts[count - 1] ?? "") !== "";
    },
    message,
    { timeoutMs: 10000 },
  );
}

async function storedTurns(key: string): Promise<any[]> {
  const stored = await loadConversationDocument(key);
  return stored.document?.conversations[0]?.turns ?? [];
}

describe("S2-1 偏好面板与侧边栏打同一个 node 侧假服务", function () {
  describe("S2-1.4 / S2-1.5 面板里新建的供应商配置在侧边栏重问", function () {
    this.timeout(120000);

    let win: any;
    let doc: Document;
    let paneId = "";
    let original: ProfilesDocument;
    let originalLastProfileId = "";
    let hadAddonGlobal = false;
    let host: HTMLElement | null = null;
    let handle: SidebarHandle | null = null;
    let key = "";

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
    /** 模型行的勾选框带模型 id 作为 value；工具栏的「显示已添加」开关没有 value。 */
    const modelBoxes = () =>
      Array.from<HTMLInputElement>(
        modelsSlot().querySelectorAll("input[type=checkbox][value]"),
      );
    const addedRows = () =>
      Array.from<HTMLElement>(
        modelsSlot().querySelectorAll(".zah-model-added-row"),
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
      // 空配置下表单直接是新建态，保存按钮文案随之从「保存」变成「创建供应商配置」。
      await until(
        () => buttons(profileSlot(), "创建供应商配置").length > 0,
        "偏好面板进入新建态",
        { timeoutMs: 8000 },
      );
    }

    async function closePane(): Promise<void> {
      trySilently(() => win?.close());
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
      hadAddonGlobal = Object.prototype.hasOwnProperty.call(
        globalThis,
        "addon",
      );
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
      host?.remove();
      host = null;
      if (key) {
        await IOUtils.remove(conversationFilePath(key), { ignoreAbsent: true });
        key = "";
      }
      await closePane();
      await writeProfiles(original);
      writeLastProfileId(originalLastProfileId);
      if (!hadAddonGlobal) {
        Reflect.deleteProperty(globalThis, "addon");
      }
    });

    it("面板里新建并拉取模型清单 → 添加 → 侧边栏切模型重问 → 回答是该模型专属、标记句也分派", async function () {
      // 1. 新建指向 node 侧假服务的配置；保存后自动拉取一次模型清单。
      setValue(textInput(profileSlot(), "https://"), ANSWER_BASE_URL);
      setValue(textInput(profileSlot(), "Magpie"), PROFILE_NAME);
      setValue(
        profileSlot().querySelector<HTMLInputElement>("input[type=password]")!,
        TEST_KEY,
      );
      button(profileSlot(), "创建供应商配置").click();

      await until(
        () => modelBoxes().length === 3,
        "保存后自动拉取到 node 假服务的模型清单",
        { timeoutMs: 10000 },
      );
      expect(
        modelBoxes()
          .map((box) => box.value)
          .sort(),
        "拉取到的模型清单与假服务契约不一致",
      ).to.deep.equal(["fake-alpha", "fake-beta", "fake-gamma"]);

      const stored = await readProfiles();
      const created = stored.profiles[0];
      expect(created, "新建后没有落盘").to.exist;
      expect(created.baseURL, "落盘的接口地址不是 node 假服务").to.equal(
        ANSWER_BASE_URL,
      );
      const profileId = created.id;

      // 2. 添加两个模型：首个自动成为默认，侧边栏首轮问的就是它。
      for (const id of ["fake-alpha", "fake-beta"]) {
        const box = modelBoxes().find((candidate) => candidate.value === id);
        expect(box, `模型清单缺少 ${id} 勾选项`).to.exist;
        box!.checked = true;
        box!.dispatchEvent(new win.Event("change", { bubbles: true }));
      }
      button(modelsSlot(), "添加勾选的模型").click();
      await until(() => addedRows().length === 2, "已添加视图列出两个模型", {
        timeoutMs: 10000,
      });
      const added = modelsOf(await readProfiles(), profileId);
      const alpha = added.find((model) => model.modelName === "fake-alpha")!;
      const beta = added.find((model) => model.modelName === "fake-beta")!;
      expect(alpha, "fake-alpha 没有落盘").to.exist;
      expect(beta, "fake-beta 没有落盘").to.exist;
      expect(alpha.isDefault, "首个添加的模型不是默认模型").to.equal(true);

      // 3. 侧边栏按偏好面板落盘的配置发问：默认模型是 Alpha，回答是 Alpha 专属文案。
      const mainWin: any = Zotero.getMainWindow();
      key = `ZAHFAKE${Date.now().toString(36).toUpperCase()}`;
      host = sidebarMarkup(mainWin.document as Document);
      handle = await mountSidebar({
        body: host,
        attachmentKey: key,
        libraryID: Zotero.Libraries.userLibraryID,
        title: "注意力机制综述",
        abstract: "本文综述注意力机制。",
        setHeaderTitle() {},
      });
      const modelButton =
        host.querySelector<HTMLButtonElement>(".zah-model-button");
      expect(modelButton, "侧边栏缺少模型按钮").to.exist;
      expect(
        modelButton!.textContent,
        "侧边栏没有按偏好面板的配置解析出默认模型",
      ).to.contain("Alpha");

      sendQuestion(host, mainWin, "什么是注意力机制？");
      await untilAnswer(host!, 1, "第一轮回答没有上屏");
      expect(
        answerTexts(host!)[0],
        "默认模型的回答不是假服务给 fake-alpha 的专属文案",
      ).to.equal(MODEL_ANSWERS["fake-alpha"]);

      // 4. 切到 Beta 再问：回答换成 Beta 专属文案，请求体 model 换了才可能拿到它。
      modelButton!.click();
      const items = Array.from<HTMLElement>(
        mainWin.document.querySelectorAll(".zah-model-menu .zah-menu-item"),
      );
      const betaItem = items.find((item) =>
        (item.textContent ?? "").includes("Beta"),
      );
      expect(betaItem, "模型菜单没有列出偏好面板里添加的 Beta").to.exist;
      betaItem!.click();
      await until(
        () => (modelButton!.textContent ?? "").includes("Beta"),
        "切换模型后侧边栏按钮没有更新",
        { timeoutMs: 8000 },
      );

      sendQuestion(host, mainWin, "再讲一遍注意力机制的实现。");
      await untilAnswer(host!, 2, "切换模型后的回答没有上屏");
      expect(
        answerTexts(host!)[1],
        "切换模型后的回答不是 fake-beta 的专属文案",
      ).to.equal(MODEL_ANSWERS["fake-beta"]);

      // 5. 带标记句的一问：回答按标记句分派，与当前模型无关。
      sendQuestion(host, mainWin, `请回答：${MARKER}`);
      await untilAnswer(host!, 3, "标记句那一轮的回答没有上屏");
      expect(answerTexts(host!)[2], "标记句没有分派到对应回答").to.equal(
        MARKER_ANSWERS[MARKER],
      );

      // 6. 落盘证据：三轮提问记的是当时解析到的模型，回答正文按模型 / 标记句各不相同。
      await until(
        async () => (await storedTurns(key)).length === 6,
        "三轮问答没有完整落盘",
        { timeoutMs: 10000 },
      );
      const turns = await storedTurns(key);
      expect(
        turns.map((turn) => turn.kind),
        "落盘的轮次结构不对",
      ).to.deep.equal([
        "question",
        "answer",
        "question",
        "answer",
        "question",
        "answer",
      ]);
      expect(turns[0].modelId, "首轮提问没有记默认模型 Alpha").to.equal(
        alpha.id,
      );
      expect(turns[1].content, "首轮回答不是 Alpha 专属文案").to.equal(
        MODEL_ANSWERS["fake-alpha"],
      );
      expect(turns[2].modelId, "切换后的提问没有记 Beta").to.equal(beta.id);
      expect(turns[3].content, "第二轮回答不是 Beta 专属文案").to.equal(
        MODEL_ANSWERS["fake-beta"],
      );
      expect(turns[4].text, "第三轮提问没有带上标记句").to.contain(MARKER);
      expect(turns[4].modelId, "标记句那一轮不该换模型").to.equal(beta.id);
      expect(turns[5].content, "标记句那一轮的回答不对").to.equal(
        MARKER_ANSWERS[MARKER],
      );
    });
  });

  describe("S2-1.1b 真实流里的思考过程条", function () {
    this.timeout(60000);

    let win: any;
    let original: ProfilesDocument;
    let originalLastProfileId = "";
    let hadAddonGlobal = false;
    let host: HTMLElement | null = null;
    let handle: SidebarHandle | null = null;
    let key = "";

    before(async function () {
      win = Zotero.getMainWindow();
      expect(win, "未取到主窗口").to.exist;
      const instance = (Zotero as any).ZoteroAIHelper;
      expect(instance, "插件实例未挂到 Zotero 全局").to.exist;
      hadAddonGlobal = Object.prototype.hasOwnProperty.call(
        globalThis,
        "addon",
      );
      if (!hadAddonGlobal) {
        Object.defineProperty(globalThis, "addon", {
          value: instance,
          configurable: true,
          writable: true,
        });
      }
      original = await readProfiles();
      originalLastProfileId = readLastProfileId();
    });

    after(async function () {
      await writeProfiles(original);
      writeLastProfileId(originalLastProfileId);
      if (!hadAddonGlobal) {
        Reflect.deleteProperty(globalThis, "addon");
      }
    });

    afterEach(async function () {
      handle?.dispose();
      handle = null;
      host?.remove();
      host = null;
      if (key) {
        await IOUtils.remove(conversationFilePath(key), { ignoreAbsent: true });
        key = "";
      }
      for (const style of Array.from<Element>(
        win.document.querySelectorAll("link[data-zah-style]"),
      )) {
        style.remove();
      }
    });

    async function runReasoningCase(
      route: typeof REASONING_CONTENT_ROUTE,
    ): Promise<void> {
      const profile = createProfile({
        name: `思考过程 ${route.field}`,
        baseURL: `http://127.0.0.1:${ANSWER_SERVER_PORT}${route.prefix}v1`,
        keyCipher: "node-fake-key",
      });
      const model = createModel({
        modelName: `reasoning-${route.field}`,
        displayName: `思考过程 ${route.field}`,
      });
      let document = upsertProfile(emptyProfilesDocument(), profile);
      document = upsertModel(document, profile.id, model);
      document = setDefaultModel(document, profile.id, model.id);
      await writeProfiles(document);
      writeLastProfileId(profile.id);

      key = `ZAHREASON${Date.now().toString(36).toUpperCase()}`;
      host = sidebarMarkup(win.document as Document);
      handle = await mountSidebar({
        body: host,
        attachmentKey: key,
        libraryID: Zotero.Libraries.userLibraryID,
        title: "注意力机制综述",
        abstract: "本文综述注意力机制。",
        setHeaderTitle() {},
      });

      const bar = () => host!.querySelector<HTMLElement>(".zah-reasoning");
      const label = () =>
        bar()?.querySelector<HTMLElement>(".zah-reasoning-label") ?? null;
      const body = () =>
        bar()?.querySelector<HTMLElement>(".zah-reasoning-body") ?? null;

      sendQuestion(host, win, "什么是注意力机制？");

      await until(() => label() !== null, "流式中的思考过程条没有出现", {
        timeoutMs: 10000,
      });
      expect(
        label()!.getAttribute("aria-expanded"),
        "流式中思考过程条没有默认展开",
      ).to.equal("true");
      expect(body()!.hidden, "展开状态下思考过程正文仍隐藏").to.equal(false);
      expect(
        body()!.textContent,
        `思考过程正文不是 ${route.field} 路径发来的`,
      ).to.equal(route.text);
      expect(
        bar()!.classList.contains("zah-reasoning-live"),
        "流式中的思考过程条没有流式标记",
      ).to.equal(true);

      await until(
        () => label()?.getAttribute("aria-expanded") === "false",
        "回答完成后思考过程条没有自动收起",
        { timeoutMs: 10000 },
      );
      expect(body()!.hidden, "收起后思考过程正文仍可见").to.equal(true);
      expect(label()!.textContent, "完成后的标签不是「思考过程」").to.equal(
        "思考过程",
      );

      const answers = answerTexts(host);
      expect(answers[answers.length - 1], "回答正文不是假服务的正文").to.equal(
        DEFAULT_ANSWER_TEXT,
      );
      expect(
        answers[answers.length - 1],
        "回答正文混入了思考过程",
      ).to.not.contain(route.text);

      await until(
        async () => {
          const turns = await storedTurns(key);
          const answer = turns[turns.length - 1];
          return answer?.kind === "answer" && answer.status === "ok";
        },
        "回答没有完整落盘",
        { timeoutMs: 10000 },
      );
      const turns = await storedTurns(key);
      expect(turns[1], "落盘的回答不对").to.deep.include({
        kind: "answer",
        status: "ok",
        content: DEFAULT_ANSWER_TEXT,
        reasoning: route.text,
      });
    }

    it("reasoning_content 字段：流式中默认展开，完成后自动收起，回答正文不含思考过程", async function () {
      await runReasoningCase(REASONING_CONTENT_ROUTE);
    });

    it("reasoning 字段：流式中默认展开，完成后自动收起，回答正文不含思考过程", async function () {
      await runReasoningCase(REASONING_ROUTE);
    });
  });
});
