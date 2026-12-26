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
  staleModelIds,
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
  const fingerprintOf = (
    document: ProfilesDocument,
    profileId: string,
    modelId: string,
  ) => savedConfigFingerprint(document, profileId, modelId);

  const withModel = (
    document: ProfilesDocument,
    profileId: string,
    modelId: string,
    patch: Partial<ReturnType<typeof createModel>>,
  ): ProfilesDocument => ({
    ...document,
    models: {
      ...document.models,
      [profileId]: document.models[profileId].map((model) =>
        model.id === modelId ? { ...model, ...patch } : model,
      ),
    },
  });

  const withProfile = (
    document: ProfilesDocument,
    patch: { name?: string; baseURL?: string; keyCipher?: string },
  ): ProfilesDocument => ({
    ...document,
    profiles: [{ ...document.profiles[0], ...patch }],
  });

  it("改接口地址、密钥密文、接口模型名、思考强度或生成参数都会换指纹", () => {
    const { document, profileId, modelId } = documentWithProfile();
    const base = fingerprintOf(document, profileId, modelId);
    expect(base, "有模型时不该是空指纹").not.toBe("");

    const changes: Array<[string, ProfilesDocument]> = [
      [
        "改接口地址",
        withProfile(document, { baseURL: "https://api.example.com/v2" }),
      ],
      ["换密钥", withProfile(document, { keyCipher: "oskv1:cipher-b" })],
      [
        "改接口模型名",
        withModel(document, profileId, modelId, { modelName: "renamed-model" }),
      ],
      [
        "改思考强度",
        withModel(document, profileId, modelId, { reasoningEffort: "high" }),
      ],
      [
        "改生成参数",
        withModel(document, profileId, modelId, {
          generationParams: { temperature: 0.7, top_p: 1 },
        }),
      ],
    ];
    for (const [what, changed] of changes) {
      expect(
        fingerprintOf(changed, profileId, modelId),
        `${what}后指纹没有变化`,
      ).not.toBe(base);
    }
  });

  it("显示名、配置名、上下文窗口、能力开关与切换默认模型都不改指纹", () => {
    const { document, profileId, modelId } = documentWithProfile();
    const base = fingerprintOf(document, profileId, modelId);

    const second = createModel({ modelName: "second-model" });
    const switched = setDefaultModel(
      upsertModel(document, profileId, second),
      profileId,
      second.id,
    );
    const kept: Array<[string, ProfilesDocument]> = [
      ["改配置名", withProfile(document, { name: "改过的名称" })],
      [
        "改显示名",
        withModel(document, profileId, modelId, { displayName: "显示名" }),
      ],
      [
        "改上下文窗口",
        withModel(document, profileId, modelId, { contextWindow: 64000 }),
      ],
      [
        "改能力开关",
        withModel(document, profileId, modelId, {
          multimodal: true,
          showReasoning: false,
        }),
      ],
      ["切换默认模型", switched],
    ];
    for (const [what, changed] of kept) {
      expect(
        fingerprintOf(changed, profileId, modelId),
        `${what}换了指纹`,
      ).toBe(base);
    }
    expect(
      fingerprintOf(switched, profileId, second.id),
      "同一配置下另一个模型的指纹被牵连",
    ).toBe(
      fingerprintOf(
        upsertModel(document, profileId, second),
        profileId,
        second.id,
      ),
    );
  });

  it("接口地址按归一语义比较：尾斜杠不算变化，大小写算", () => {
    const { document, profileId, modelId } = documentWithProfile();
    const base = fingerprintOf(document, profileId, modelId);
    expect(
      fingerprintOf(
        withProfile(document, { baseURL: "https://api.example.com/v1/" }),
        profileId,
        modelId,
      ),
      "尾斜杠换了指纹",
    ).toBe(base);
    expect(
      fingerprintOf(
        withProfile(document, { baseURL: " https://api.example.com/v1 " }),
        profileId,
        modelId,
      ),
      "首尾空白换了指纹",
    ).toBe(base);
    expect(
      fingerprintOf(
        withProfile(document, { baseURL: "https://API.example.com/v1" }),
        profileId,
        modelId,
      ),
      "地址大小写没有被当成变化",
    ).not.toBe(base);
  });

  it("配置或模型不存在时为空指纹", () => {
    const { document, profileId, modelId } = documentWithProfile();
    expect(fingerprintOf(document, "profile-missing", modelId)).toBe("");
    expect(fingerprintOf(document, profileId, "model-missing")).toBe("");
  });
});

describe("逐模型验证记录的作废规则", () => {
  const recordedOf = (entries: Array<[string, string]>) =>
    new Map(
      entries.map(([modelId, fingerprint]) => [modelId, { fingerprint }]),
    );

  function twoModels() {
    const profile = createProfile({
      name: "主配置",
      baseURL: "https://api.example.com/v1",
      keyCipher: "oskv1:cipher-a",
    });
    let document = upsertProfile(emptyProfilesDocument(), profile);
    const first = createModel({ modelName: "first-model" });
    const second = createModel({ modelName: "second-model" });
    document = upsertModel(document, profile.id, first);
    document = upsertModel(document, profile.id, second);
    document = setDefaultModel(document, profile.id, first.id);
    const recorded = recordedOf([
      [first.id, savedConfigFingerprint(document, profile.id, first.id)],
      [second.id, savedConfigFingerprint(document, profile.id, second.id)],
    ]);
    return { document, profile, first, second, recorded };
  }

  it("改单模型的思考强度只作废该模型", () => {
    const { document, profile, first, second, recorded } = twoModels();
    const changed = {
      ...document,
      models: {
        [profile.id]: document.models[profile.id].map((model) =>
          model.id === second.id
            ? { ...model, reasoningEffort: "high" }
            : model,
        ),
      },
    };
    expect(staleModelIds(changed, profile.id, recorded)).toEqual([second.id]);
    expect(
      staleModelIds(document, profile.id, recorded),
      "没改动的文档也有作废模型",
    ).toEqual([]);
    expect(
      staleModelIds(
        { ...document, profiles: [{ ...profile, name: "改过的名称" }] },
        profile.id,
        recorded,
      ),
      "改配置名作废了模型",
    ).toEqual([]);
  });

  it("改供应商配置的接口地址或密钥作废该配置下全部模型", () => {
    const { document, profile, first, second, recorded } = twoModels();
    for (const patch of [
      { baseURL: "https://api.example.com/v2" },
      { keyCipher: "oskv1:cipher-b" },
    ]) {
      const changed = {
        ...document,
        profiles: [{ ...profile, ...patch }],
      };
      expect(
        staleModelIds(changed, profile.id, recorded).sort(),
        JSON.stringify(patch),
      ).toEqual([first.id, second.id].sort());
    }
  });

  it("模型被移除后它的记录失效，切默认模型不作废任何模型", () => {
    const { document, profile, second, recorded } = twoModels();
    const removed = {
      ...document,
      models: {
        [profile.id]: document.models[profile.id].filter(
          (model) => model.id !== second.id,
        ),
      },
    };
    expect(staleModelIds(removed, profile.id, recorded)).toEqual([second.id]);
    expect(
      staleModelIds(
        setDefaultModel(document, profile.id, second.id),
        profile.id,
        recorded,
      ),
      "切换默认模型作废了模型",
    ).toEqual([]);
  });
});
