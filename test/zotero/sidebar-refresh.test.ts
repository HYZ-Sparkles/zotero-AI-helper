// Seam 2a：偏好面板保存配置后，已挂载的侧边栏要自己重读 profiles.json 并解除空态。
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
  removeProfile,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import {
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import type {
  SidebarContext,
  SidebarHandle,
} from "../../src/modules/ui/sidebar";
import { mountSidebar } from "../../src/modules/ui/sidebar";

describe("侧边栏跟随配置保存（Seam 2a）", function () {
  this.timeout(30000);

  let win: any;
  let original: ProfilesDocument;
  let originalLastProfileId = "";
  let body: HTMLElement | null = null;
  let hadAddonGlobal = false;

  function mountBody(): HTMLElement {
    const doc: Document = win.document;
    const host = doc.createElement("div");
    host.className = "zah-sidebar";
    host.style.cssText =
      "position:fixed;top:0;left:-2000px;width:372px;height:600px;";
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
    doc.documentElement.append(host);
    return host;
  }

  function contextOf(target: HTMLElement, key: string): SidebarContext {
    return {
      body: target,
      attachmentKey: key,
      libraryID: 1,
      title: "侧边栏刷新探针",
      abstract: "本文用于验证配置保存后侧边栏重读。",
      setHeaderTitle() {},
    };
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

  const modelButton = (): HTMLButtonElement | null =>
    body?.querySelector<HTMLButtonElement>(".zah-model-button") ?? null;

  function watchMutations(): {
    records: MutationRecord[];
    stop(): void;
  } {
    const records: MutationRecord[] = [];
    const observer = new win.MutationObserver((list: MutationRecord[]) => {
      records.push(...list);
    });
    observer.observe(body, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    return {
      records,
      stop() {
        observer.disconnect();
      },
    };
  }

  function describeMutations(records: MutationRecord[]): string {
    return records
      .slice(0, 5)
      .map((record) => {
        const target = record.target as Element;
        return `${record.type}:${target.className || target.nodeName}`;
      })
      .join("，");
  }

  before(async function () {
    win = Zotero.getMainWindow();
    expect(win, "未取到主窗口").to.exist;
    const instance = (Zotero as any).ZoteroAIHelper;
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
  });

  after(async function () {
    await writeProfiles(original);
    writeLastProfileId(originalLastProfileId);
    if (!hadAddonGlobal) {
      Reflect.deleteProperty(globalThis, "addon");
    }
  });

  afterEach(function () {
    body?.remove();
    body = null;
    const styles = win.document.querySelectorAll("link[data-zah-style]");
    for (const style of Array.from(styles)) {
      style.remove();
    }
  });

  it("偏好面板保存出第一个模型后，已挂载的侧边栏不再提示未配置", async function () {
    const key = `ZAHREFRESH${Date.now().toString(36).toUpperCase()}`;
    body = mountBody();
    const handle: SidebarHandle = await mountSidebar(contextOf(body, key));

    await until(() => modelButton() !== null, "侧边栏输入区挂载");
    expect(
      modelButton()!.textContent,
      "空配置时侧边栏没有提示未配置模型",
    ).to.equal("未配置模型，点击配置");

    // 模拟偏好面板写盘：writeProfiles 是偏好面板与侧边栏之间的唯一约定。
    const profile = createProfile({
      name: "侧边栏刷新",
      baseURL: "http://127.0.0.1:9/v1",
      keyCipher: "seam2-refresh",
    });
    const model = createModel({ modelName: "seam2-refresh" });
    let next = upsertProfile(emptyProfilesDocument(), profile);
    next = upsertModel(next, profile.id, model);
    next = setDefaultModel(next, profile.id, model.id);
    await writeProfiles(next);

    await until(
      () => (modelButton()?.textContent ?? "").includes("seam2-refresh"),
      "保存配置后侧边栏没有读到新模型",
    );
    expect(modelButton()!.textContent, "侧边栏模型文案不对").to.equal(
      "侧边栏刷新 · seam2-refresh",
    );
    expect(
      modelButton()!.getAttribute("aria-haspopup"),
      "侧边栏仍按未配置模型处理（按钮不是弹菜单行为）",
    ).to.equal("menu");

    handle.dispose();
  });

  it("与当前对话无关的写盘不改动侧边栏 DOM", async function () {
    const key = `ZAHSILENT${Date.now().toString(36).toUpperCase()}`;
    const current = createProfile({
      name: "当前配置",
      baseURL: "http://127.0.0.1:9/v1",
      keyCipher: "seam2-silent",
    });
    const currentModel = createModel({ modelName: "current-model" });
    let document = upsertProfile(emptyProfilesDocument(), current);
    document = upsertModel(document, current.id, currentModel);
    document = setDefaultModel(document, current.id, currentModel.id);
    await writeProfiles(document);

    body = mountBody();
    const handle: SidebarHandle = await mountSidebar(contextOf(body, key));
    await until(
      () => (modelButton()?.textContent ?? "").includes("current-model"),
      "挂载后侧边栏没有显示当前模型",
    );

    const observer = watchMutations();
    await Zotero.Promise.delay(50);
    observer.records.length = 0;

    const unrelated = createProfile({
      name: "无关配置",
      baseURL: "http://127.0.0.1:9/v1",
      keyCipher: "seam2-silent-other",
    });
    const unrelatedModel = createModel({ modelName: "unrelated-model" });
    let next = upsertProfile(document, unrelated);
    next = upsertModel(next, unrelated.id, unrelatedModel);
    await writeProfiles(next);

    for (let round = 0; round < 10; round += 1) {
      await Zotero.Promise.delay(30);
    }
    expect(
      observer.records.length,
      `无关写盘触发了 DOM 变更：${describeMutations(observer.records)}`,
    ).to.equal(0);
    expect(modelButton()!.textContent, "无关写盘改动了底行文案").to.equal(
      "当前配置 · current-model",
    );

    // 同一条观察通道必须能捕获相关写盘，否则上面的空记录可能只是观察器没生效。
    await writeProfiles(removeProfile(next, current.id));
    await until(
      () => observer.records.length > 0,
      "相关写盘没有触发 DOM 变更（观察器未生效）",
    );
    expect(modelButton()!.textContent, "回退到的模型没有渲染").to.equal(
      "无关配置 · unrelated-model",
    );
    observer.stop();
    handle.dispose();
  });

  it("当前对话没记住模型时，新增默认模型后底行跟随新模型", async function () {
    const key = `ZAHDEFAULT${Date.now().toString(36).toUpperCase()}`;
    await writeProfiles(emptyProfilesDocument());

    body = mountBody();
    const handle: SidebarHandle = await mountSidebar(contextOf(body, key));
    await until(() => modelButton() !== null, "侧边栏输入区挂载");
    expect(
      modelButton()!.textContent,
      "空配置时侧边栏没有提示未配置模型",
    ).to.equal("未配置模型，点击配置");

    // 空配置下挂载，对话记不住任何模型，解析只看配置里的默认模型。
    const profile = createProfile({
      name: "默认模型切换",
      baseURL: "http://127.0.0.1:9/v1",
      keyCipher: "seam2-default",
    });
    const first = createModel({ modelName: "first-model" });
    let document = upsertProfile(emptyProfilesDocument(), profile);
    document = upsertModel(document, profile.id, first);
    document = setDefaultModel(document, profile.id, first.id);
    await writeProfiles(document);
    await until(
      () => (modelButton()?.textContent ?? "").includes("first-model"),
      "写入第一个模型后底行没有跟随",
    );
    expect(modelButton()!.textContent).to.equal("默认模型切换 · first-model");

    const second = createModel({ modelName: "second-model" });
    let next = upsertModel(document, profile.id, second);
    next = setDefaultModel(next, profile.id, second.id);
    await writeProfiles(next);
    await until(
      () => (modelButton()?.textContent ?? "").includes("second-model"),
      "改默认模型后底行没有跟随",
    );
    expect(modelButton()!.textContent).to.equal("默认模型切换 · second-model");
    handle.dispose();
  });

  it("只改当前模型的显示名或能力时底行跟随，不被身份过滤吞掉", async function () {
    const key = `ZAHMETA${Date.now().toString(36).toUpperCase()}`;
    await writeProfiles(emptyProfilesDocument());

    body = mountBody();
    const handle: SidebarHandle = await mountSidebar(contextOf(body, key));
    await until(() => modelButton() !== null, "侧边栏输入区挂载");

    const profile = createProfile({
      name: "元数据配置",
      baseURL: "http://127.0.0.1:9/v1",
      keyCipher: "seam2-meta",
    });
    const model = createModel({ modelName: "meta-model" });
    let document = upsertProfile(emptyProfilesDocument(), profile);
    document = upsertModel(document, profile.id, model);
    document = setDefaultModel(document, profile.id, model.id);
    await writeProfiles(document);
    await until(
      () => (modelButton()?.textContent ?? "").includes("meta-model"),
      "写入模型后底行没有跟随",
    );

    // 偏好面板的「编辑模型」改的正是这些字段：id 不变，但底行文案要变。
    const renamed = { ...model, displayName: "改过的显示名" };
    await writeProfiles({
      ...document,
      models: { [profile.id]: [renamed] },
    });
    await until(
      () => (modelButton()?.textContent ?? "").includes("改过的显示名"),
      "只改显示名后底行没有跟随（身份过滤把渲染字段变更吞掉了）",
    );
    expect(modelButton()!.textContent).to.equal("元数据配置 · 改过的显示名");

    // 改配置名同理：底行前缀用的是 profile.name。
    await writeProfiles({
      ...document,
      profiles: [{ ...profile, name: "改过的配置名" }],
      models: { [profile.id]: [renamed] },
    });
    await until(
      () => (modelButton()?.textContent ?? "").includes("改过的配置名"),
      "只改配置名后底行没有跟随",
    );
    expect(modelButton()!.textContent).to.equal("改过的配置名 · 改过的显示名");

    handle.dispose();
  });
});
