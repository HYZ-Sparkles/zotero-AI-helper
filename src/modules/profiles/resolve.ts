import type { Model, ProfilesDocument, Profile } from "./schema";
import { defaultModelOf, findProfile, modelsOf } from "./schema";

export interface ResolvedModel {
  profile: Profile;
  model: Model;
}

/**
 * 按「记住的配置 → 全局上次使用 → 第一个有效配置」回退，
 * 模型按「记住的模型 → 该配置默认模型」回退。无可用配置返回 null。
 */
export function resolveModel(
  document: ProfilesDocument,
  profileId?: string,
  modelId?: string,
): ResolvedModel | null {
  const requested = profileId ? findProfile(document, profileId) : undefined;
  const profile = requested ?? document.profiles[0];
  if (!profile) {
    return null;
  }
  const models = modelsOf(document, profile.id);
  if (!models.length) {
    return null;
  }
  const remembered = modelId
    ? models.find((model) => model.id === modelId)
    : undefined;
  const model = remembered ?? defaultModelOf(document, profile.id) ?? models[0];
  return { profile, model };
}
