import { describe, expect, it } from "vitest";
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
  SavedRevisions,
  savedConfigFingerprint,
} from "../../src/modules/prefs/savedConfig";

function documentWithProfile(): {
  document: ProfilesDocument;
  profileId: string;
  modelId: string;
} {
  const profile = createProfile({
    name: "主配置",
    baseURL: "https://api.example.com/v1",
    keyCipher: "oskv1:cipher-a",
  });
  const model = createModel({ modelName: "main-model" });
  let document = upsertProfile(emptyProfilesDocument(), profile);
  document = upsertModel(document, profile.id, model);
  document = setDefaultModel(document, profile.id, model.id);
  return { document, profileId: profile.id, modelId: model.id };
}

describe("保存修订号", () => {
  it("初始为 0，每次保存只推高该配置的保存修订号", () => {
    const revisions = new SavedRevisions();
    expect(revisions.of("profile-a")).toBe(0);
    expect(revisions.bump("profile-a")).toBe(1);
    expect(revisions.bump("profile-a")).toBe(2);
    expect(revisions.of("profile-a")).toBe(2);
    expect(revisions.of("profile-b"), "保存一个配置不该改动另一个").toBe(0);
  });

  it("请求票据记下发起时的保存修订号；同身份同保存修订号才算数", () => {
    const { document, profileId } = documentWithProfile();
    const revisions = new SavedRevisions();
    revisions.bump(profileId);
    const ticket = revisions.ticket(profileId);
    expect(ticket).toEqual({ profileId, revision: 1 });
    expect(revisions.isCurrent(ticket, document)).toBe(true);

    revisions.bump(profileId);
    expect(revisions.isCurrent(ticket, document), "保存后旧票据仍然有效").toBe(
      false,
    );
    expect(
      revisions.isCurrent(revisions.ticket(profileId), document),
      "最新票据无效",
    ).toBe(true);
  });

  it("别的配置保存或另一个配置的票据不影响当前配置", () => {
    const { document, profileId } = documentWithProfile();
    const revisions = new SavedRevisions();
    const ticket = revisions.ticket(profileId);
    revisions.bump("profile-other");
    expect(revisions.isCurrent(ticket, document)).toBe(true);
    expect(
      revisions.isCurrent(
        { profileId: "profile-other", revision: 0 },
        document,
      ),
      "不存在的配置的票据被判为有效",
    ).toBe(false);
  });

  it("配置从配置文档里消失后，属于它的票据作废", () => {
    const { document, profileId } = documentWithProfile();
    const revisions = new SavedRevisions();
    const ticket = revisions.ticket(profileId);
    revisions.forget(profileId);
    expect(
      revisions.isCurrent(ticket, emptyProfilesDocument()),
      "配置已删除仍接受旧响应",
    ).toBe(false);
  });
});

describe("已保存配置指纹", () => {
  it("影响请求的值变化会换指纹，改名与显示名不算", () => {
    const { document, profileId, modelId } = documentWithProfile();
    const base = savedConfigFingerprint(document, profileId);
    expect(base).not.toBe("");

    const renamed = {
      ...document,
      profiles: [{ ...document.profiles[0], name: "改过的名称" }],
    };
    expect(
      savedConfigFingerprint(renamed, profileId),
      "改名不该让验证状态失效",
    ).toBe(base);

    const displayRenamed = {
      ...document,
      models: {
        [profileId]: document.models[profileId].map((model) =>
          model.id === modelId ? { ...model, displayName: "显示名" } : model,
        ),
      },
    };
    expect(
      savedConfigFingerprint(displayRenamed, profileId),
      "改显示名不该让验证状态失效",
    ).toBe(base);

    const addressChanged = {
      ...document,
      profiles: [
        { ...document.profiles[0], baseURL: "https://api.example.com/v2" },
      ],
    };
    expect(
      savedConfigFingerprint(addressChanged, profileId),
      "改接口地址后验证状态没有失效",
    ).not.toBe(base);

    const keyChanged = {
      ...document,
      profiles: [{ ...document.profiles[0], keyCipher: "oskv1:cipher-b" }],
    };
    expect(
      savedConfigFingerprint(keyChanged, profileId),
      "换密钥后验证状态没有失效",
    ).not.toBe(base);

    const generationChanged = {
      ...document,
      models: {
        [profileId]: document.models[profileId].map((model) =>
          model.id === modelId
            ? { ...model, generationParams: { temperature: 0.7, top_p: 1 } }
            : model,
        ),
      },
    };
    expect(
      savedConfigFingerprint(generationChanged, profileId),
      "改默认模型的生成参数后验证状态没有失效",
    ).not.toBe(base);

    const otherModelChanged = {
      ...generationChanged,
      models: {
        [profileId]: generationChanged.models[profileId].map((model) =>
          model.id === modelId ? { ...model, generationParams: {} } : model,
        ),
      },
    };
    expect(
      savedConfigFingerprint(otherModelChanged, profileId),
      "生成参数回到未启用后验证状态没有失效",
    ).toBe(base);

    const extraChanged = {
      ...document,
      profiles: [{ ...document.profiles[0], extraParams: { x: 1 } }],
    };
    expect(
      savedConfigFingerprint(extraChanged, profileId),
      "改接口公共参数后验证状态没有失效",
    ).not.toBe(base);

    const reasoningChanged = {
      ...document,
      models: {
        [profileId]: document.models[profileId].map((model) =>
          model.id === modelId
            ? { ...model, reasoningParams: { reasoning_effort: "high" } }
            : model,
        ),
      },
    };
    expect(
      savedConfigFingerprint(reasoningChanged, profileId),
      "改默认模型的思考参数后验证状态没有失效",
    ).not.toBe(base);
  });

  it("切换默认模型会换指纹，配置不存在时为空指纹", () => {
    const { document, profileId } = documentWithProfile();
    const base = savedConfigFingerprint(document, profileId);
    const second = createModel({ modelName: "second-model" });
    const switched = setDefaultModel(
      upsertModel(document, profileId, second),
      profileId,
      second.id,
    );
    expect(
      savedConfigFingerprint(switched, profileId),
      "换默认模型后验证状态没有失效",
    ).not.toBe(base);
    expect(savedConfigFingerprint(document, "profile-missing")).toBe("");
  });
});
