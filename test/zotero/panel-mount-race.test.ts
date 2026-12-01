// Seam 2a：同一 body 上两次挂载（宿主可能连续触发 onRender）不能互相清空 DOM。
// 依据见 docs/adr/0001「面板挂载按 body 串行」。
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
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
import type { PanelContext, PanelHandle } from "../../src/modules/ui/panel";
import { mountPanel } from "../../src/modules/ui/panel";

let profileId = "";
let modelId = "";

describe("面板并发挂载（Seam 2a）", function () {
  this.timeout(30000);

  let win: any;
  let original: ProfilesDocument;
  let originalLastProfileId = "";
  let body: HTMLElement | null = null;
  let hadAddonGlobal = false;

  function mountBody(): HTMLElement {
    const doc: Document = win.document;
    const host = doc.createElement("div");
    host.className = "zah-panel";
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

  function contextOf(target: HTMLElement, key: string): PanelContext {
    return {
      body: target,
      attachmentKey: key,
      libraryID: 1,
      title: "并发挂载探针",
      abstract: "本文用于验证并发挂载。",
      setHeaderTitle() {},
    };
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
    const profile = createProfile({
      name: "Seam2 并发挂载",
      baseURL: "http://127.0.0.1:9/v1",
      keyCipher: "seam2-mount-race",
    });
    profileId = profile.id;
    const model = createModel({ modelName: "seam2-mount" });
    modelId = model.id;
    let profiles = upsertProfile(emptyProfilesDocument(), profile);
    profiles = upsertModel(profiles, profile.id, model);
    profiles = setDefaultModel(profiles, profile.id, model.id);
    await writeProfiles(profiles);
    writeLastProfileId(profile.id);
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

  it("并发挂载只留一份输入区，卸载旧 handle 不影响当前面板", async function () {
    const key = `ZAHMOUNT${Date.now().toString(36).toUpperCase()}`;
    body = mountBody();

    const [first, second]: PanelHandle[] = await Promise.all([
      mountPanel(contextOf(body, key)),
      mountPanel(contextOf(body, key)),
    ]);

    expect(
      body.querySelectorAll(".zah-composer"),
      "并发挂载留下了多份输入区",
    ).to.have.lengthOf(1);
    expect(body.querySelectorAll(".zah-textarea")).to.have.lengthOf(1);

    first.dispose();
    expect(
      body.querySelector(".zah-textarea"),
      "旧 handle 卸载把当前面板清空了",
    ).to.exist;

    second.dispose();
    expect(
      body.querySelector(".zah-textarea"),
      "当前 handle 卸载后输入区仍在",
    ).to.equal(null);
  });
});
