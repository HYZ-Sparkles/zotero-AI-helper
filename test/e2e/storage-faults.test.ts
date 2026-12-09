// S2-5.3 / S2-10.3 / US 26 / US 50：数据出事时用户看到什么（可读提示、密钥明文、技术细节只进日志）。
// 故障注入只作用于本文件的用例：afterEach 还原 installHostStorage、Zotero.OSKeyStore 与 Zotero.debug。
import { ANSWER_SERVER_PORT } from "../../scripts/answerServerPort.mjs";
import type {
  AnswerTurn,
  Conversation,
  ConversationDocument,
  QuestionTurn,
} from "../../src/modules/conversation/schema";
import { CONVERSATION_SCHEMA_VERSION } from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  loadConversationDocument,
} from "../../src/modules/conversation/store";
import { MODEL_TEST_STATUS_ID } from "../../src/modules/prefs/modelWorkspace";
import { mountProfilesEditor } from "../../src/modules/prefs/profilesEditor";
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import {
  KEY_CIPHER_PREFIX,
  decryptKey,
  encryptKey,
} from "../../src/modules/profiles/secrets";
import {
  profilesPath,
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import type { HostStorage } from "../../src/modules/storage/hostStorage";
import {
  createZoteroHostStorage,
  installHostStorage,
} from "../../src/modules/storage/hostStorage";
import { mountSidebar, type SidebarHandle } from "../../src/modules/ui/sidebar";
import { until } from "./harness";
import { createSidebarHost } from "./sidebarHost";

const TEST_KEY = "sk-t75-plaintext-4c1f9a";
const ANSWER_BASE_URL = `http://127.0.0.1:${ANSWER_SERVER_PORT}/v1`;

/** 产品文案：断言等值，防止技术细节混进用户可见文案。 */
const SAVE_FAILED_NOTICE = "对话保存失败，详情见日志";
const CORRUPT_NOTICE = "对话文件无法读取，已隔离旧文件并从空对话开始";
const KEY_STORE_UNAVAILABLE_NOTICE =
  "系统密钥库不可用，密钥只能以明文保存在插件数据目录";
const PLAINTEXT_KEY_STATUS = "密钥以明文保存（系统密钥库不可用）";
const ENCRYPTED_KEY_STATUS = "密钥已加密保存";

const KEY_CHARS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const createdKeys: string[] = [];

let win: any;
let hadAddonGlobal = false;
let originalDebug: typeof Zotero.debug;
let body: HTMLElement | null = null;
let handle: SidebarHandle | null = null;
let profileId = "";
let modelId = "";

function testKey(): string {
  let key = "PST";
  while (key.length < 8) {
    key += KEY_CHARS[Math.floor(Math.random() * KEY_CHARS.length)];
  }
  createdKeys.push(key);
  return key;
}

async function rawWrite(path: string, text: string): Promise<void> {
  await IOUtils.makeDirectory(PathUtils.parent(path) as string, {
    createAncestors: true,
    ignoreExisting: true,
  });
  await IOUtils.writeUTF8(path, text);
}

/** 该 PDF 附件 key 在对话目录里的全部文件：正式文件、临时文件与 corrupt 隔离副本。 */
async function filesOfKey(key: string): Promise<string[]> {
  const dir = PathUtils.parent(conversationFilePath(key)) as string;
  const found: string[] = [];
  if (!(await IOUtils.exists(dir))) {
    return found;
  }
  await Zotero.File.iterateDirectory(dir, (entry) => {
    if (!entry.isDir && entry.name.startsWith(`${key}.json`)) {
      found.push(entry.path);
    }
  });
  return found;
}

async function cleanupTestData(): Promise<void> {
  handle?.dispose();
  handle = null;
  body?.remove();
  body = null;
  for (const key of createdKeys.splice(0)) {
    for (const path of await filesOfKey(key)) {
      await IOUtils.remove(path, { ignoreAbsent: true });
    }
  }
  for (const style of Array.from<Element>(
    win.document.querySelectorAll("link[data-zah-style]"),
  )) {
    style.remove();
  }
}

function setValue(
  element: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement,
  value: string,
): void {
  element.value = value;
  element.dispatchEvent(new win.Event("input", { bubbles: true }));
  element.dispatchEvent(new win.Event("change", { bubbles: true }));
}

function buttonLabels(root: ParentNode): string[] {
  return Array.from<HTMLButtonElement>(root.querySelectorAll("button")).map(
    (button) => (button.textContent ?? "").trim(),
  );
}

function exactButton(root: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from<HTMLButtonElement>(
    root.querySelectorAll("button"),
  ).find((button) => (button.textContent ?? "").trim() === text);
  const labels = Array.from<HTMLButtonElement>(
    root.querySelectorAll("button"),
  ).map((button) => (button.textContent ?? "").trim());
  expect(found, `缺少「${text}」按钮；现有按钮：${labels.join(" / ")}`).to
    .exist;
  return found!;
}

function inputByPlaceholder(
  root: ParentNode,
  placeholder: string,
): HTMLInputElement {
  const found = Array.from<HTMLInputElement>(
    root.querySelectorAll("input"),
  ).find((input) => input.getAttribute("placeholder") === placeholder);
  const all = Array.from<HTMLInputElement>(root.querySelectorAll("input")).map(
    (input) => `${input.type}:${input.getAttribute("placeholder")}`,
  );
  expect(
    found,
    `缺少 placeholder 为「${placeholder}」的输入框；现有输入框=[${all.join(" / ")}]`,
  ).to.exist;
  return found!;
}

function passwordInput(root: ParentNode): HTMLInputElement {
  const found = root.querySelector<HTMLInputElement>("input[type=password]");
  expect(found, "偏好面板缺少密钥输入框").to.exist;
  return found!;
}

function mountBody(doc: Document): HTMLElement {
  const host = createSidebarHost(doc);
  const thread = doc.createElement("div");
  thread.className = "zah-thread";
  thread.setAttribute("data-zah", "thread");
  const composer = doc.createElement("div");
  composer.className = "zah-composer";
  composer.setAttribute("data-zah", "composer");
  host.append(thread, composer);
  doc.documentElement!.append(host);
  return host;
}

async function mountSidebarFor(key: string): Promise<HTMLElement> {
  body = mountBody(win.document as Document);
  handle = await mountSidebar({
    body,
    attachmentKey: key,
    libraryID: Zotero.Libraries.userLibraryID,
    title: "故障注入用例",
    abstract: "",
    setHeaderTitle() {},
  });
  const textarea = body.querySelector<HTMLTextAreaElement>(".zah-textarea");
  expect(textarea, "侧边栏没有挂载出输入区").to.exist;
  return body;
}

function sendQuestion(host: HTMLElement, text: string): void {
  const textarea = host.querySelector<HTMLTextAreaElement>(".zah-textarea");
  expect(textarea, "输入区缺少 textarea").to.exist;
  textarea!.value = text;
  textarea!.dispatchEvent(new win.Event("input", { bubbles: true }));
  const sendButton = host.querySelector<HTMLButtonElement>(".zah-send");
  expect(sendButton, "输入区缺少发送按钮").to.exist;
  sendButton!.click();
}

function noticeElement(host: HTMLElement): HTMLElement | null {
  return host.querySelector<HTMLElement>(".zah-notice");
}

function visibleNoticeText(host: HTMLElement): string {
  const node = noticeElement(host);
  return node && !node.hidden ? (node.textContent ?? "") : "";
}

function seededDocument(): ConversationDocument {
  const question: QuestionTurn = {
    kind: "question",
    id: "question-faults",
    text: "已落盘的一问",
    createdAt: 1_700_000_000_000,
    material: { imageHashes: [], carryFullText: false },
    profileId,
    modelId,
  };
  const answer: AnswerTurn = {
    kind: "answer",
    id: "answer-faults",
    content: "已落盘的一答",
    status: "ok",
  };
  const conversation: Conversation = {
    id: "conversation-faults",
    title: "已落盘的一轮",
    titleSource: "manual",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_500,
    carryFullText: false,
    currentProfileId: profileId,
    modelByProfile: { [profileId]: modelId },
    turns: [question, answer],
  };
  return {
    schemaVersion: CONVERSATION_SCHEMA_VERSION,
    libraryID: Zotero.Libraries.userLibraryID,
    activeConversationId: conversation.id,
    conversations: [conversation],
  };
}

describe("S2-5.3 / 10.3 / US 50 数据出事时用户看到的可读结果", function () {
  this.timeout(60000);

  before(function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    originalDebug = Zotero.debug;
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
  });

  after(function () {
    if (!hadAddonGlobal) {
      Reflect.deleteProperty(globalThis, "addon");
    }
  });

  describe("S2-10.3 损坏或未知版本的对话文件加载后给出可读提示", function () {
    this.timeout(30000);

    afterEach(async function () {
      await cleanupTestData();
    });

    it("JSON 损坏与 schemaVersion 未知：侧边栏各给一次可读提示，原文件被隔离而非覆盖", async function () {
      const cases = [
        { label: "JSON 损坏", raw: '{"schemaVersion": 2, "conversations": [' },
        {
          label: "schemaVersion 未知",
          raw: JSON.stringify({ schemaVersion: 99, conversations: [] }),
        },
      ];
      for (const item of cases) {
        const key = testKey();
        await rawWrite(conversationFilePath(key), item.raw);

        const host = await mountSidebarFor(key);
        await until(
          () => visibleNoticeText(host) !== "",
          `${item.label}：侧边栏没有可读提示`,
          {
            timeoutMs: 4000,
          },
        );

        const text = visibleNoticeText(host);
        expect(text, `${item.label}：提示文案不可读`).to.equal(CORRUPT_NOTICE);
        expect(
          noticeElement(host)?.dataset.kind,
          `${item.label}：提示不是需要读的级别`,
        ).to.equal("danger");
        for (const leaked of ["NS_ERROR", ".json", "/", "Error", key]) {
          expect(
            text,
            `${item.label}：提示里漏出了技术细节「${leaked}」`,
          ).to.not.contain(leaked);
        }

        // 从空对话开始：对话区没有任何一轮，输入区可用。
        expect(
          host.querySelectorAll(".zah-question"),
          `${item.label}：没有从空对话开始`,
        ).to.have.lengthOf(0);
        expect(
          host.querySelector(".zah-textarea"),
          `${item.label}：输入区不可用`,
        ).to.exist;

        // 旧文件被改名隔离，原路径不再留文件，副本内容与原文一致。
        const copies = (await filesOfKey(key)).filter((path) =>
          path.includes(".json.corrupt-"),
        );
        expect(copies, `${item.label}：原文件没有被隔离`).to.have.lengthOf(1);
        expect(
          await IOUtils.readUTF8(copies[0]),
          `${item.label}：隔离副本不是原文`,
        ).to.equal(item.raw);
        expect(
          await IOUtils.exists(conversationFilePath(key)),
          `${item.label}：原路径仍留着文件`,
        ).to.equal(false);

        await cleanupTestData();
      }
    });
  });

  describe("S2-5.3 密钥落盘原文与密钥库不可用（US 25–26）", function () {
    this.timeout(30000);

    let originalProfiles: ProfilesDocument;
    let originalLastProfileId: string;
    let probe: HTMLElement | null = null;
    let restoreKeyStore: (() => void) | null = null;

    before(async function () {
      originalProfiles = await readProfiles();
      originalLastProfileId = readLastProfileId();
    });

    // 两条分支都从「没有任何配置」的新建态开始，省掉处理上一条用例留下的配置。
    beforeEach(async function () {
      await writeProfiles(emptyProfilesDocument());
      writeLastProfileId("");
    });

    after(async function () {
      await writeProfiles(originalProfiles);
      writeLastProfileId(originalLastProfileId);
    });

    afterEach(function () {
      restoreKeyStore?.();
      restoreKeyStore = null;
      probe?.remove();
      probe = null;
    });

    /** 偏好面板探针：主窗口 DOM 里挂产品 `mountProfilesEditor`（含模型工作区）。 */
    function mountPrefs(): HTMLElement {
      const doc = win.document as Document;
      const host = doc.createElement("div");
      host.style.cssText =
        "position:fixed;top:0;left:-2000px;width:620px;height:800px;";
      const profileSlot = doc.createElement("div");
      profileSlot.id = "zah-profile-slot";
      const models = doc.createElement("div");
      models.id = "zah-models-slot";
      const status = doc.createElement("div");
      status.id = MODEL_TEST_STATUS_ID;
      status.className = "zah-pref-status";
      status.setAttribute("role", "status");
      host.append(profileSlot, models, status);
      doc.documentElement!.append(host);
      mountProfilesEditor(win as Window);
      return host;
    }

    function prefsNotice(host: HTMLElement): HTMLElement | null {
      return host.querySelector<HTMLElement>(".zah-pref-notice");
    }

    /** 密钥字段自己的状态行：`.zah-pref-hint` 在表单里有多处，按字段标签定位。 */
    function keyStatusText(host: HTMLElement): string {
      const keyField = Array.from<HTMLElement>(
        host.querySelectorAll(".zah-profile-field"),
      ).find((node) =>
        (node.querySelector("label")?.textContent ?? "").includes("密钥"),
      );
      const hint = keyField?.querySelector<HTMLElement>(
        ".zah-pref-hint[role='status']",
      );
      expect(hint, "密钥字段缺少状态提示").to.exist;
      return hint!.textContent ?? "";
    }

    /** 配置编辑器的保存反馈行；模型工作区那一行是另一个 `#zah-model-test-status`。 */
    function saveFeedbackText(host: HTMLElement): string {
      const status = host.querySelector<HTMLElement>(
        "#zah-profile-slot .zah-pref-status",
      );
      return status?.textContent ?? "";
    }

    /** 走产品新建流程：填名称、地址、密钥，点「创建供应商配置」。 */
    async function createProfileWithKey(
      host: HTMLElement,
      name: string,
    ): Promise<void> {
      await until(
        () => buttonLabels(host).includes("创建供应商配置"),
        "偏好面板没有进入新建态",
      );
      setValue(inputByPlaceholder(host, "例如 Magpie"), name);
      setValue(
        inputByPlaceholder(host, "https://api.example.com/v1"),
        ANSWER_BASE_URL,
      );
      setValue(passwordInput(host), TEST_KEY);
      exactButton(host, "创建供应商配置").click();
      await until(
        async () =>
          (await readProfiles()).profiles.some((item) => item.name === name),
        "保存后配置没有落盘",
        { timeoutMs: 8000 },
      );
    }

    function breakKeyStore(): void {
      const keyStore = (Zotero as any).OSKeyStore;
      expect(keyStore, "Zotero.OSKeyStore 不存在").to.exist;
      const encrypt = keyStore.encrypt;
      const decrypt = keyStore.decrypt;
      const fail = async () => {
        throw new Error("OS key store unavailable (injected)");
      };
      keyStore.encrypt = fail;
      keyStore.decrypt = fail;
      restoreKeyStore = () => {
        keyStore.encrypt = encrypt;
        keyStore.decrypt = decrypt;
        expect(keyStore.encrypt, "密钥库补丁没有还原").to.equal(encrypt);
        expect(keyStore.decrypt, "密钥库补丁没有还原").to.equal(decrypt);
      };
      expect(keyStore.encrypt, "注入的密钥库故障没有生效").to.equal(fail);
    }

    it("真实密钥库可用：配置文档原文只有密文，界面只显示已加密状态", async function () {
      // 环境对齐断言：这一分支成立的前提是真实密钥库能加密也能解密。
      const probed = await encryptKey(TEST_KEY);
      expect(
        probed.encrypted,
        "真实密钥库不可用（encryptKey 明文降级）：S2-5.3 的可用分支无法成立",
      ).to.equal(true);
      expect(probed.keyCipher.startsWith(KEY_CIPHER_PREFIX)).to.equal(true);
      expect(
        await decryptKey(probed.keyCipher),
        "真实密钥库解不回原文",
      ).to.equal(TEST_KEY);

      probe = mountPrefs();
      await createProfileWithKey(probe, "T75 加密配置");

      const raw = await IOUtils.readUTF8(profilesPath());
      expect(raw, "供应商配置文档原文含密钥明文").to.not.contain(TEST_KEY);
      expect(raw, "供应商配置文档里没有密文").to.contain(KEY_CIPHER_PREFIX);
      const saved = (await readProfiles()).profiles.find(
        (item) => item.name === "T75 加密配置",
      );
      expect(saved?.keyCipher.startsWith(KEY_CIPHER_PREFIX)).to.equal(true);
      expect(
        await decryptKey(saved!.keyCipher),
        "落盘的密文不是这把密钥（原文不含明文就说明不了问题）",
      ).to.equal(TEST_KEY);

      await until(
        () => keyStatusText(probe!) === ENCRYPTED_KEY_STATUS,
        "保存后密钥状态没有变成已加密",
        { timeoutMs: 8000 },
      );
      expect(
        prefsNotice(probe!)?.hidden,
        "可用分支不该出现明文保存提示",
      ).to.equal(true);
      const keyInput = passwordInput(probe!);
      expect(keyInput.hidden, "已保存后密钥输入框应隐藏").to.equal(true);
      expect(keyInput.value, "已保存后密钥输入框仍留着内容").to.equal("");
      expect(
        probe.querySelector<HTMLElement>(".zah-key-mask")?.hidden,
        "已保存后掩码应可见",
      ).to.equal(false);
      expect(probe.textContent ?? "", "界面出现了密钥明文").to.not.contain(
        TEST_KEY,
      );
    });

    it("密钥库不可用（注入 encrypt / decrypt 抛错）：偏好面板提示明文保存，文档原文就是明文", async function () {
      breakKeyStore();
      const degraded = await encryptKey(TEST_KEY);
      expect(degraded.encrypted, "注入的密钥库故障没有走到明文降级").to.equal(
        false,
      );

      probe = mountPrefs();
      await createProfileWithKey(probe, "T75 明文配置");
      await until(
        () => prefsNotice(probe!)?.hidden === false,
        "偏好面板没有出现明文保存提示",
        { timeoutMs: 8000 },
      );

      const notice = prefsNotice(probe!);
      expect(notice?.textContent, "明文保存提示文案不对").to.equal(
        KEY_STORE_UNAVAILABLE_NOTICE,
      );
      expect(
        saveFeedbackText(probe!),
        "保存反馈里没有说明密钥是明文",
      ).to.contain("明文保存在插件数据目录");

      const raw = await IOUtils.readUTF8(profilesPath());
      expect(raw, "明文降级后文档原文里没有密钥").to.contain(TEST_KEY);
      expect(raw, "明文降级后文档里仍出现了密文前缀").to.not.contain(
        KEY_CIPHER_PREFIX,
      );
      const saved = (await readProfiles()).profiles.find(
        (item) => item.name === "T75 明文配置",
      );
      expect(saved?.keyCipher, "明文降级的 keyCipher 不是密钥原文").to.equal(
        TEST_KEY,
      );
      await until(
        () => keyStatusText(probe!) === PLAINTEXT_KEY_STATUS,
        "密钥字段没有标出明文保存",
        { timeoutMs: 8000 },
      );
    });
  });

  describe("S2-10 / US 50 写盘失败只出一次可读提示，技术细节只进日志", function () {
    this.timeout(60000);

    let originalProfiles: ProfilesDocument;
    let originalLastProfileId: string;

    before(async function () {
      originalProfiles = await readProfiles();
      originalLastProfileId = readLastProfileId();

      const sentProfile = createProfile({
        name: "T75 写盘故障",
        baseURL: ANSWER_BASE_URL,
        keyCipher: "t75-write-fault-key",
      });
      const sentModel = createModel({
        modelName: "t75-fault-echo",
        displayName: "T75 故障模型",
      });
      let document = upsertProfile(emptyProfilesDocument(), sentProfile);
      document = upsertModel(document, sentProfile.id, sentModel);
      document = setDefaultModel(document, sentProfile.id, sentModel.id);
      await writeProfiles(document);
      writeLastProfileId(sentProfile.id);
      profileId = sentProfile.id;
      modelId = sentModel.id;
    });

    after(async function () {
      await writeProfiles(originalProfiles);
      writeLastProfileId(originalLastProfileId);
    });

    afterEach(async function () {
      (Zotero as any).debug = originalDebug;
      installHostStorage(null);
      await cleanupTestData();
    });

    interface FaultyStorage {
      storage: HostStorage;
      failedWrites(): number;
    }

    /** 真实 Zotero 后端外面包一层：只有指定操作抛错，其余照常读写。 */
    function failingStorage(
      operation: "writeUTF8" | "move" | "makeDirectory",
      detail: string,
      options: { partialWrite?: boolean } = {},
    ): FaultyStorage {
      let count = 0;
      const fail = async (...args: unknown[]): Promise<never> => {
        count += 1;
        if (options.partialWrite) {
          // 磁盘满：写到一半没空间了，落盘路径上留下半截内容。
          const [path, text] = args as [string, string];
          await IOUtils.writeUTF8(path, String(text).slice(0, 40));
        }
        throw new Error(detail);
      };
      const storage = {
        ...createZoteroHostStorage(),
        [operation]: fail,
      } as unknown as HostStorage;
      return { storage, failedWrites: () => count };
    }

    function captureDebug(): string[] {
      const lines: string[] = [];
      (Zotero as any).debug = (message: string) => {
        lines.push(String(message));
      };
      return lines;
    }

    async function runWriteFault(options: {
      label: string;
      operation: "writeUTF8" | "move" | "makeDirectory";
      partialWrite?: boolean;
      detail(key: string): string;
    }): Promise<void> {
      const key = testKey();
      const raw = `${JSON.stringify(seededDocument(), null, 2)}\n`;
      await rawWrite(conversationFilePath(key), raw);
      const detail = options.detail(key);
      const faulty = failingStorage(options.operation, detail, {
        partialWrite: options.partialWrite === true,
      });
      installHostStorage(faulty.storage);
      const logged = captureDebug();

      const host = await mountSidebarFor(key);
      sendQuestion(host, "第一个问题");
      await until(
        () => visibleNoticeText(host) !== "",
        `${options.label}：写盘失败没有可读提示`,
        {
          timeoutMs: 8000,
        },
      );

      const text = visibleNoticeText(host);
      expect(text, `${options.label}：提示文案不可读`).to.equal(
        SAVE_FAILED_NOTICE,
      );
      expect(
        noticeElement(host)?.dataset.kind,
        `${options.label}：提示不是需要读的级别`,
      ).to.equal("danger");
      for (const leaked of ["NS_ERROR", ".json", "/", "Error", key]) {
        expect(
          text,
          `${options.label}：提示里漏出了技术细节「${leaked}」`,
        ).to.not.contain(leaked);
      }
      const failuresAfterFirst = faulty.failedWrites();
      expect(
        failuresAfterFirst,
        `${options.label}：第一次写盘没有失败`,
      ).to.be.at.least(1);
      expect(
        logged.join("\n"),
        `${options.label}：日志里没有技术细节`,
      ).to.contain(detail);

      // 第二次写失败：提示不叠加、不重复（第一次的提示已经被新的发送收起，不该再出现）。
      sendQuestion(host, "第二个问题");
      await until(
        () => faulty.failedWrites() > failuresAfterFirst,
        `${options.label}：第二次写盘没有失败`,
        { timeoutMs: 8000 },
      );
      expect(
        visibleNoticeText(host),
        `${options.label}：同一次挂载里又弹了一次提示`,
      ).to.equal("");
      expect(
        host.querySelectorAll(".zah-notice"),
        `${options.label}：提示被堆成了多个节点`,
      ).to.have.lengthOf(1);
      // 失败计数在抛错时自增，日志由调用方的 catch 写；等日志跟上再断言条数。
      await until(
        () => logged.filter((line) => line.includes(detail)).length >= 2,
        `${options.label}：两次失败的技术细节没有各进一条日志`,
        { timeoutMs: 8000 },
      );
      expect(
        logged.filter((line) => line.includes(detail)),
        `${options.label}：两次失败的技术细节没有各进一条日志`,
      ).to.have.lengthOf(2);

      // 对话文件没有被写坏：原文一字未变，换回真实后端还能正常读回。
      expect(
        await IOUtils.readUTF8(conversationFilePath(key)),
        `${options.label}：对话文件被写坏`,
      ).to.equal(raw);
      installHostStorage(null);
      const reloaded = await loadConversationDocument(key);
      expect(
        reloaded.status,
        `${options.label}：原对话文件读不回来了`,
      ).to.equal("loaded");
      expect(
        reloaded.document?.conversations,
        `${options.label}：读回的对话不是原来那一份`,
      ).to.have.lengthOf(1);
    }

    it("磁盘满（writeUTF8 抛 ENOSPC）：一次可读提示，细节只进日志，原对话文件完好", async function () {
      await runWriteFault({
        label: "磁盘满",
        operation: "writeUTF8",
        partialWrite: true,
        detail: (key) =>
          `NS_ERROR_FILE_NO_DEVICE_SPACE: write ${conversationFilePath(key)}.tmp-1700000000000 failed`,
      });
    });

    it("目录只读（move 抛 ACCESS_DENIED）：一次可读提示，细节只进日志，原对话文件完好", async function () {
      await runWriteFault({
        label: "目录只读",
        operation: "move",
        detail: (key) =>
          `NS_ERROR_FILE_ACCESS_DENIED: rename to ${conversationFilePath(key)} denied, read-only directory`,
      });
    });

    it("权限失败（makeDirectory 抛 ACCESS_DENIED）：一次可读提示，细节只进日志，原对话文件完好", async function () {
      await runWriteFault({
        label: "权限失败",
        operation: "makeDirectory",
        detail: (key) =>
          `NS_ERROR_FILE_ACCESS_DENIED: makeDirectory ${PathUtils.parent(conversationFilePath(key))} denied`,
      });
    });
  });
});
