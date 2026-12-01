/** 归属于单个模型的高级生成参数：只有出现且为有限数值的键才进入请求体。 */
export interface GenerationParams {
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
}

/** 公共参数 JSON 的保留键，也是提示文案里的固定顺序。 */
export const GENERATION_PARAM_KEYS = [
  "temperature",
  "top_p",
  "max_tokens",
] as const;

export type GenerationParamKey = (typeof GENERATION_PARAM_KEYS)[number];

/** 接口级实体：一组 OpenAI 兼容接入参数及其下的若干模型。 */
export interface Profile {
  id: string;
  name: string;
  baseURL: string;
  /** `oskv1:` 前缀为系统密钥库密文，其余按明文降级处理。 */
  keyCipher: string;
  extraParams: Record<string, unknown>;
}

export interface Model {
  id: string;
  modelName: string;
  displayName?: string;
  contextWindow?: number;
  multimodal: boolean;
  showReasoning: boolean;
  reasoningParams: Record<string, unknown>;
  /** 缺省表示三项都不发送：新添加的模型没有预填推荐值。 */
  generationParams?: GenerationParams;
  isDefault: boolean;
}

export interface ProfilesDocument {
  schemaVersion: number;
  profiles: Profile[];
  /** 按 profile id 分组的模型列表。 */
  models: Record<string, Model[]>;
}

/**
 * 文档版本：v2 把生成参数从供应商配置搬到每个模型。旧版本文档读盘时一次性迁移，
 * 下一次写盘就落成 v2。
 */
export const PROFILES_SCHEMA_VERSION = 2;

export type JSONObjectParse =
  { ok: true; value: Record<string, unknown> } | { ok: false; message: string };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 公共参数 JSON 里出现的生成参数保留键：这些参数只归属具体模型。 */
export function reservedGenerationKeysIn(
  params: Record<string, unknown>,
): GenerationParamKey[] {
  return GENERATION_PARAM_KEYS.filter((key) =>
    Object.prototype.hasOwnProperty.call(params, key),
  );
}

/** 额外请求参数与思考参数只接受 JSON 对象；空白文本等价于空对象。 */
export function parseJSONObjectField(text: string): JSONObjectParse {
  const trimmed = text.trim();
  if (!trimmed) {
    return { ok: true, value: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, message: "JSON 格式无效" };
  }
  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      message: '必须是 JSON 对象，例如 {"reasoning_effort":"medium"}',
    };
  }
  return { ok: true, value: parsed };
}

function newId(prefix: string): string {
  const crypto = globalThis.crypto;
  const suffix = crypto?.randomUUID
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${suffix}`;
}

/** 稳定 id：随机生成，删除后不被后续创建复用。 */
export function newProfileId(): string {
  return newId("profile");
}

export function newModelId(): string {
  return newId("model");
}

export function createProfile(input: {
  name: string;
  baseURL?: string;
  keyCipher?: string;
}): Profile {
  return {
    id: newProfileId(),
    name: input.name,
    baseURL: input.baseURL ?? "",
    keyCipher: input.keyCipher ?? "",
    extraParams: {},
  };
}

export function createModel(input: {
  modelName: string;
  displayName?: string;
  contextWindow?: number;
  multimodal?: boolean;
  isDefault?: boolean;
}): Model {
  const model: Model = {
    id: newModelId(),
    modelName: input.modelName,
    multimodal: input.multimodal ?? false,
    showReasoning: true,
    reasoningParams: {},
    isDefault: input.isDefault ?? false,
  };
  if (input.displayName) {
    model.displayName = input.displayName;
  }
  if (typeof input.contextWindow === "number") {
    model.contextWindow = input.contextWindow;
  }
  return model;
}

export function emptyProfilesDocument(): ProfilesDocument {
  return { schemaVersion: PROFILES_SCHEMA_VERSION, profiles: [], models: {} };
}

export function modelsOf(
  document: ProfilesDocument,
  profileId: string,
): Model[] {
  return document.models[profileId] ?? [];
}

export function findProfile(
  document: ProfilesDocument,
  profileId: string,
): Profile | undefined {
  return document.profiles.find((profile) => profile.id === profileId);
}

export function findModel(
  document: ProfilesDocument,
  profileId: string,
  modelId: string,
): Model | undefined {
  return modelsOf(document, profileId).find((model) => model.id === modelId);
}

export function defaultModelOf(
  document: ProfilesDocument,
  profileId: string,
): Model | undefined {
  const models = modelsOf(document, profileId);
  return models.find((model) => model.isDefault) ?? models[0];
}

function withSingleDefault(models: Model[], preferredId?: string): Model[] {
  if (!models.length) {
    return [];
  }
  const preferred =
    models.find((model) => model.id === preferredId) ??
    models.find((model) => model.isDefault) ??
    models[0];
  return models.map((model) => ({
    ...model,
    isDefault: model.id === preferred.id,
  }));
}

function withModels(
  document: ProfilesDocument,
  profileId: string,
  models: Model[],
): ProfilesDocument {
  return { ...document, models: { ...document.models, [profileId]: models } };
}

export function upsertProfile(
  document: ProfilesDocument,
  profile: Profile,
): ProfilesDocument {
  const exists = document.profiles.some((item) => item.id === profile.id);
  return {
    ...document,
    profiles: exists
      ? document.profiles.map((item) =>
          item.id === profile.id ? profile : item,
        )
      : [...document.profiles, profile],
    models: {
      ...document.models,
      [profile.id]: modelsOf(document, profile.id),
    },
  };
}

export function removeProfile(
  document: ProfilesDocument,
  profileId: string,
): ProfilesDocument {
  const models = { ...document.models };
  delete models[profileId];
  return {
    ...document,
    profiles: document.profiles.filter((profile) => profile.id !== profileId),
    models,
  };
}

export function upsertModel(
  document: ProfilesDocument,
  profileId: string,
  model: Model,
): ProfilesDocument {
  const current = modelsOf(document, profileId);
  const exists = current.some((item) => item.id === model.id);
  const merged = exists
    ? current.map((item) => (item.id === model.id ? model : item))
    : [...current, model];
  return withModels(
    document,
    profileId,
    withSingleDefault(merged, model.isDefault ? model.id : undefined),
  );
}

export function removeModel(
  document: ProfilesDocument,
  profileId: string,
  modelId: string,
): ProfilesDocument {
  const remaining = modelsOf(document, profileId).filter(
    (model) => model.id !== modelId,
  );
  return withModels(document, profileId, withSingleDefault(remaining));
}

/** 撤销移除：放回原位置，不动其他模型的默认标记；恢复默认由调用方显式指定。 */
export function insertModelAt(
  document: ProfilesDocument,
  profileId: string,
  model: Model,
  index: number,
): ProfilesDocument {
  const current = modelsOf(document, profileId);
  if (current.some((item) => item.id === model.id)) {
    return document;
  }
  const at = Math.min(Math.max(index, 0), current.length);
  return withModels(document, profileId, [
    ...current.slice(0, at),
    model,
    ...current.slice(at),
  ]);
}

export function setDefaultModel(
  document: ProfilesDocument,
  profileId: string,
  modelId: string,
): ProfilesDocument {
  return withModels(
    document,
    profileId,
    withSingleDefault(modelsOf(document, profileId), modelId),
  );
}

/** 只留有限数值：字符串与 null 一律视为未启用；范围由编辑器校验，读盘不丢用户值。 */
export function sanitizeGenerationParams(value: unknown): GenerationParams {
  const source: Record<string, unknown> = isPlainObject(value) ? value : {};
  const params: GenerationParams = {};
  for (const key of GENERATION_PARAM_KEYS) {
    const raw = source[key];
    if (typeof raw === "number" && Number.isFinite(raw)) {
      params[key] = raw;
    }
  }
  return params;
}

function sanitizeModel(value: Model): Model | null {
  if (!isPlainObject(value) || typeof value.id !== "string" || !value.id) {
    return null;
  }
  if (typeof value.modelName !== "string") {
    return null;
  }
  const model: Model = {
    id: value.id,
    modelName: value.modelName,
    multimodal: value.multimodal === true,
    showReasoning: value.showReasoning !== false,
    reasoningParams: isPlainObject(value.reasoningParams)
      ? value.reasoningParams
      : {},
    isDefault: value.isDefault === true,
  };
  if (typeof value.displayName === "string" && value.displayName) {
    model.displayName = value.displayName;
  }
  if (typeof value.contextWindow === "number" && value.contextWindow > 0) {
    model.contextWindow = value.contextWindow;
  }
  const generationParams = sanitizeGenerationParams(value.generationParams);
  if (Object.keys(generationParams).length) {
    model.generationParams = generationParams;
  }
  return model;
}

function sanitizeProfile(value: Profile): Profile | null {
  if (!isPlainObject(value) || typeof value.id !== "string" || !value.id) {
    return null;
  }
  const profile: Profile = {
    id: value.id,
    name: typeof value.name === "string" ? value.name : "",
    baseURL: typeof value.baseURL === "string" ? value.baseURL : "",
    keyCipher: typeof value.keyCipher === "string" ? value.keyCipher : "",
    extraParams: isPlainObject(value.extraParams) ? value.extraParams : {},
  };
  return profile;
}

/** 旧版配置级生成参数一次性复制给当时已有的每个模型；模型自己的值优先。 */
function withMigratedGenerationParams(
  model: Model,
  legacy: GenerationParams | undefined,
): Model {
  if (!legacy || !Object.keys(legacy).length) {
    return model;
  }
  return {
    ...model,
    generationParams: { ...legacy, ...model.generationParams },
  };
}

/** 读盘后的整形：补默认模型、丢弃损坏条目，保证「每组配置恰有一个默认模型」。 */
export function normalizeProfilesDocument(
  document: ProfilesDocument,
): ProfilesDocument {
  const migrating =
    typeof document.schemaVersion !== "number" ||
    document.schemaVersion < PROFILES_SCHEMA_VERSION;
  const profiles: Profile[] = [];
  const legacyGeneration = new Map<string, GenerationParams>();
  const seen = new Set<string>();
  for (const raw of Array.isArray(document.profiles) ? document.profiles : []) {
    const profile = sanitizeProfile(raw);
    if (!profile || seen.has(profile.id)) {
      continue;
    }
    seen.add(profile.id);
    if (migrating) {
      legacyGeneration.set(
        profile.id,
        sanitizeGenerationParams((raw as { advanced?: unknown }).advanced),
      );
    }
    profiles.push(profile);
  }
  const models: Record<string, Model[]> = {};
  for (const profile of profiles) {
    const rawModels = document.models?.[profile.id];
    const cleaned = (Array.isArray(rawModels) ? rawModels : [])
      .map(sanitizeModel)
      .filter((model): model is Model => model !== null)
      .map((model) =>
        migrating
          ? withMigratedGenerationParams(
              model,
              legacyGeneration.get(profile.id),
            )
          : model,
      );
    models[profile.id] = withSingleDefault(cleaned);
  }
  return { schemaVersion: PROFILES_SCHEMA_VERSION, profiles, models };
}
