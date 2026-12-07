// Seam 2a：无关的配置写盘不得改动已挂载侧边栏的 DOM；其余配置跟随用例在 seam1。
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
import { createSidebarHost } from "./sidebarHost";

describe("无关的配置写盘不动侧边栏 DOM（Seam 2a）", function () {
  this.timeout(30000);

  let win: any;
  let original: ProfilesDocument;
  let originalLastProfileId = "";
  let body: HTMLElement | null = null;
  let hadAddonGlobal = false;

  function mountBody(): HTMLElement {
    const doc: Document = win.document;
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
    for (const style of Array.from<Element>(styles)) {
      style.remove();
    }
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
});
