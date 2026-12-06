import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  openAttachmentConversations,
  type AttachmentConversations,
} from "../../src/modules/conversation/attachmentConversations";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import { writeProfiles } from "../../src/modules/profiles/store";
import { installHostStorage } from "../../src/modules/storage/hostStorage";
import { deriveSidebarState, renderKey } from "../../src/modules/ui/state";
import { createMemoryHostStorage } from "./hostStorage";

const ATTACHMENT_KEY = "{{SECRET_xd6crbxn}}";

async function until(predicate: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error(message);
}

function openHandle(): Promise<AttachmentConversations> {
  return openAttachmentConversations({
    attachmentKey: ATTACHMENT_KEY,
    libraryID: 1,
    title: "配置刷新探针",
    abstract: "本文用于验证配置写盘后快照与渲染键。",
    window: () => null,
    pdfDocument: () => null,
  });
}

function profileNamed(name: string): ReturnType<typeof createProfile> {
  return createProfile({
    name,
    baseURL: "http://127.0.0.1:9/v1",
    keyCipher: "seam1-refresh",
  });
}

function documentWith(
  base: ProfilesDocument,
  profile: ReturnType<typeof createProfile>,
  model: ReturnType<typeof createModel>,
): ProfilesDocument {
  return setDefaultModel(
    upsertModel(upsertProfile(base, profile), profile.id, model),
    profile.id,
    model.id,
  );
}

describe("配置写盘后的快照与渲染键（Seam 1）", () => {
  let handle: AttachmentConversations | null = null;

  beforeEach(async () => {
    installHostStorage(createMemoryHostStorage());
    vi.stubGlobal("Zotero", {
      debug: () => {},
      Items: { getByLibraryAndKeyAsync: async () => false },
    });
    await writeProfiles(emptyProfilesDocument());
  });

  afterEach(() => {
    handle?.dispose();
    handle = null;
    installHostStorage(null);
    vi.unstubAllGlobals();
  });

  it("偏好面板保存出第一个模型后，快照不再提示未配置", async () => {
    handle = await openHandle();
    expect(
      deriveSidebarState(handle.state()).needsProfileSetup,
      "空配置时快照应提示未配置模型",
    ).toBe(true);
    const before = renderKey(handle.state());

    const profile = profileNamed("侧边栏刷新");
    const model = createModel({ modelName: "seam1-refresh" });
    await writeProfiles(documentWith(emptyProfilesDocument(), profile, model));
    handle.profilesChanged();

    await until(
      () => deriveSidebarState(handle!.state()).models.current !== null,
      "保存配置后快照没有读到新模型",
    );
    const derived = deriveSidebarState(handle.state());
    expect(derived.needsProfileSetup).toBe(false);
    expect(derived.models.current?.modelName).toBe("seam1-refresh");
    expect(
      renderKey(handle.state()),
      "配置从空到有模型，渲染键必须变",
    ).not.toBe(before);
  });

  it("与当前对话无关的写盘重读了配置，但渲染键不变", async () => {
    const current = profileNamed("当前配置");
    const currentModel = createModel({ modelName: "current-model" });
    const currentDocument = documentWith(
      emptyProfilesDocument(),
      current,
      currentModel,
    );
    await writeProfiles(currentDocument);

    handle = await openHandle();
    expect(deriveSidebarState(handle.state()).models.current?.modelName).toBe(
      "current-model",
    );
    const before = renderKey(handle.state());

    const unrelated = profileNamed("无关配置");
    const unrelatedModel = createModel({ modelName: "unrelated-model" });
    await writeProfiles(
      documentWith(currentDocument, unrelated, unrelatedModel),
    );
    handle.profilesChanged();

    await until(
      () => handle!.state().profiles.profiles.length === 2,
      "无关写盘后快照没有重读配置",
    );
    expect(
      renderKey(handle.state()),
      "无关写盘改了渲染键，侧边栏会白重渲染一次",
    ).toBe(before);
    expect(deriveSidebarState(handle.state()).models.current?.profileName).toBe(
      "当前配置",
    );
  });

  it("当前对话没记住模型时，新增默认模型后渲染键跟随", async () => {
    handle = await openHandle();

    const profile = profileNamed("默认模型切换");
    const first = createModel({ modelName: "first-model" });
    const base = documentWith(emptyProfilesDocument(), profile, first);
    await writeProfiles(base);
    handle.profilesChanged();

    await until(
      () =>
        deriveSidebarState(handle!.state()).models.current?.modelName ===
        "first-model",
      "写入第一个模型后渲染键没有跟随",
    );
    const afterFirst = renderKey(handle.state());

    const second = createModel({ modelName: "second-model" });
    await writeProfiles(
      setDefaultModel(
        upsertModel(base, profile.id, second),
        profile.id,
        second.id,
      ),
    );
    handle.profilesChanged();

    await until(
      () =>
        deriveSidebarState(handle!.state()).models.current?.modelName ===
        "second-model",
      "改默认模型后渲染键没有跟随",
    );
    expect(renderKey(handle.state()), "默认模型变了渲染键必须变").not.toBe(
      afterFirst,
    );
  });

  it("只改显示名或配置名时渲染键跟随，不被身份过滤吞掉", async () => {
    handle = await openHandle();

    const profile = profileNamed("元数据配置");
    const model = createModel({ modelName: "meta-model" });
    const base = documentWith(emptyProfilesDocument(), profile, model);
    await writeProfiles(base);
    handle.profilesChanged();

    await until(
      () =>
        deriveSidebarState(handle!.state()).models.current?.modelName ===
        "meta-model",
      "写入模型后渲染键没有跟随",
    );

    // 偏好面板的「编辑模型」改的正是这些字段：id 不变，但底行文案要变。
    const renamed = { ...model, displayName: "改过的显示名" };
    const beforeDisplayName = renderKey(handle.state());
    await writeProfiles({ ...base, models: { [profile.id]: [renamed] } });
    handle.profilesChanged();

    await until(
      () =>
        deriveSidebarState(handle!.state()).models.current?.modelName ===
        "改过的显示名",
      "只改显示名后渲染键没有跟随",
    );
    expect(
      renderKey(handle.state()),
      "只改显示名时渲染键没变，底行文案会停在旧值",
    ).not.toBe(beforeDisplayName);

    // 改配置名同理：底行前缀用的是 profile.name。
    const beforeProfileName = renderKey(handle.state());
    await writeProfiles({
      ...base,
      profiles: [{ ...profile, name: "改过的配置名" }],
      models: { [profile.id]: [renamed] },
    });
    handle.profilesChanged();

    await until(
      () =>
        deriveSidebarState(handle!.state()).models.current?.profileName ===
        "改过的配置名",
      "只改配置名后渲染键没有跟随",
    );
    expect(
      renderKey(handle.state()),
      "只改配置名时渲染键没变，底行前缀会停在旧值",
    ).not.toBe(beforeProfileName);
  });
});
