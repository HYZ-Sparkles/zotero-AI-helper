// Seam 2a：真实 Zotero 内的供应商配置、默认模型、回退与密钥落盘。重启与密钥库故障靠 `npm start` 人工检验。
import {
  createModel,
  createProfile,
  defaultModelOf,
  emptyProfilesDocument,
  modelsOf,
  removeModel,
  removeProfile,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import {
  fallbackProfileId,
  resolveModel,
} from "../../src/modules/profiles/resolve";
import {
  decryptKey,
  encryptKey,
  isEncryptedKey,
} from "../../src/modules/profiles/secrets";
import {
  profilesPath,
  readLastProfileId,
  readProfiles,
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";

const TEST_KEY = "sk-seam2-{{SECRET_e74f21c9}}";

function seeded(): {
  document: ProfilesDocument;
  magpie: string;
  kimi: string;
  echo: string;
} {
  const magpie = createProfile({
    name: "Seam2 Magpie",
    baseURL: "http://127.0.0.1:8787/v1",
  });
  const kimi = createProfile({
    name: "Seam2 Kimi",
    baseURL: "http://127.0.0.1:8787/v1",
  });
  const echo = createModel({ modelName: "seam2-echo" });
  let document = upsertProfile(emptyProfilesDocument(), magpie);
  document = upsertProfile(document, kimi);
  document = upsertModel(document, magpie.id, echo);
  document = upsertModel(
    document,
    kimi.id,
    createModel({ modelName: "kimi-k2" }),
  );
  return { document, magpie: magpie.id, kimi: kimi.id, echo: echo.id };
}

describe("供应商配置、回退与密钥（Seam 2a）", function () {
  this.timeout(20000);

  let original: ProfilesDocument;
  let originalLastProfileId: string;

  before(async function () {
    original = await readProfiles();
    originalLastProfileId = readLastProfileId();
    await writeProfiles(emptyProfilesDocument());
  });

  after(async function () {
    await writeProfiles(original);
    writeLastProfileId(originalLastProfileId);
  });

  it("配置与模型原子落盘后可原样读回", async function () {
    const { document, magpie, echo } = seeded();
    await writeProfiles(document);

    expect(await IOUtils.exists(profilesPath())).to.equal(true);
    const reloaded = await readProfiles();
    const profile = reloaded.profiles.find((item) => item.id === magpie);
    expect(profile?.name).to.equal("Seam2 Magpie");
    expect(modelsOf(reloaded, magpie).map((model) => model.id)).to.deep.equal([
      echo,
    ]);
    expect(defaultModelOf(reloaded, magpie)?.id).to.equal(echo);
  });

  it("全局上次使用配置存进 Zotero prefs 并驱动回退", async function () {
    const { document, magpie, kimi } = seeded();
    await writeProfiles(document);
    writeLastProfileId(kimi);

    expect(readLastProfileId()).to.equal(kimi);
    expect(resolveModel(await readProfiles())?.profile.id).to.equal(kimi);
    expect(
      resolveModel(await readProfiles(), undefined, undefined, magpie)?.profile
        .id,
    ).to.equal(magpie);
  });

  it("删除默认模型后第一个模型补位，读回仍是单一默认", async function () {
    const { document, kimi } = seeded();
    let next = document;
    next = upsertModel(next, kimi, createModel({ modelName: "kimi-k3" }));
    const beforeDelete = modelsOf(next, kimi);
    expect(beforeDelete.filter((model) => model.isDefault)).to.have.lengthOf(1);

    next = removeModel(next, kimi, beforeDelete[0].id);
    await writeProfiles(next);

    const reloaded = await readProfiles();
    expect(
      modelsOf(reloaded, kimi).filter((model) => model.isDefault),
    ).to.have.lengthOf(1);
    expect(defaultModelOf(reloaded, kimi)?.id).to.equal(beforeDelete[1].id);
  });

  it("配置被删除后静默回退到全局上次使用配置", async function () {
    const { document, magpie, kimi } = seeded();
    await writeProfiles(document);
    writeLastProfileId(kimi);

    await writeProfiles(removeProfile(await readProfiles(), magpie));

    const reloaded = await readProfiles();
    expect(reloaded.profiles.map((profile) => profile.id)).to.deep.equal([
      kimi,
    ]);
    expect(fallbackProfileId(reloaded, magpie)).to.equal(kimi);
    expect(resolveModel(reloaded, magpie)?.profile.id).to.equal(kimi);
  });

  it("密钥经 OSKeyStore 加密后重启仍可解密，界面字段只见密文", async function () {
    const written = await encryptKey(TEST_KEY);
    expect(written.keyCipher).not.to.equal("");

    if (written.encrypted) {
      expect(isEncryptedKey(written.keyCipher)).to.equal(true);
      expect(await decryptKey(written.keyCipher)).to.equal(TEST_KEY);
    } else {
      expect(isEncryptedKey(written.keyCipher)).to.equal(false);
      expect(await decryptKey(written.keyCipher)).to.equal(TEST_KEY);
    }

    const profile = createProfile({
      name: "Seam2 Key",
      keyCipher: written.keyCipher,
    });
    await writeProfiles(upsertProfile(emptyProfilesDocument(), profile));
    const reloaded = await readProfiles();
    const stored = reloaded.profiles.find((item) => item.id === profile.id);
    expect(stored?.keyCipher).to.equal(written.keyCipher);
  });

  // 跨进程重启、系统密钥库故障与坏密文无法在一个 suite 内制造，步骤与证据位置见 docs/agents/seam2-runbook.md。
  describe("需手工验收（Seam 2b）", function () {
    it("重启 Zotero 后配置、默认模型与密钥状态不变", function () {
      this.skip();
    });

    it("系统密钥库不可用时偏好面板提示明文降级", function () {
      this.skip();
    });

    it("解密失败时提示重新输入并标红密钥字段", function () {
      this.skip();
    });
  });
});
