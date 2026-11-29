export interface AdvancedParams {
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
}

/** 接口级实体：一组 OpenAI 兼容接入参数及其下的若干模型。 */
export interface Profile {
  id: string;
  name: string;
  baseURL: string;
  /** `oskv1:` 前缀为系统密钥库密文，其余按明文降级处理。 */
  keyCipher: string;
  advanced: AdvancedParams;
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
  isDefault: boolean;
}

export interface ProfilesDocument {
  schemaVersion: number;
  profiles: Profile[];
  /** 按 profile id 分组的模型列表。 */
  models: Record<string, Model[]>;
}

export const PROFILES_SCHEMA_VERSION = 1;

export function emptyProfilesDocument(): ProfilesDocument {
  return { schemaVersion: PROFILES_SCHEMA_VERSION, profiles: [], models: {} };
}

export function modelsOf(
  document: ProfilesDocument,
  profileId: string,
): Model[] {
  return document.models[profileId] ?? [];
}

export function defaultModelOf(
  document: ProfilesDocument,
  profileId: string,
): Model | undefined {
  const models = modelsOf(document, profileId);
  return models.find((model) => model.isDefault) ?? models[0];
}

export function findProfile(
  document: ProfilesDocument,
  profileId: string,
): Profile | undefined {
  return document.profiles.find((profile) => profile.id === profileId);
}
