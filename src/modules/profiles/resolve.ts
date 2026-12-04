import type { Model, ProfilesDocument, Profile } from "./schema";
import { defaultModelOf, findModel, findProfile, modelsOf } from "./schema";
import { readLastProfileId } from "./store";

export interface ResolvedModel {
  profile: Profile;
  model: Model;
}

/** 配置被删除后的静默回退：全局上次使用配置 → 第一个有效配置。 */
export function fallbackProfileId(
  document: ProfilesDocument,
  lastProfileId: string,
): string {
  const last = lastProfileId ? findProfile(document, lastProfileId) : undefined;
  const usable = last ?? document.profiles[0];
  return usable && modelsOf(document, usable.id).length ? usable.id : "";
}

function ambientLastProfileId(): string {
  try {
    return readLastProfileId();
  } catch {
    return "";
  }
}

/**
 * 按「记住的配置 → 全局上次使用配置 → 第一个有效配置」回退，
 * 模型按「记住的模型 → 该配置默认模型」回退。无可用配置返回 null。
 * `lastProfileId` 省略时读 Zotero prefs 里的全局上次使用配置。
 */
export function resolveModel(
  document: ProfilesDocument,
  profileId?: string,
  modelId?: string,
  lastProfileId?: string,
): ResolvedModel | null {
  const last =
    lastProfileId === undefined ? ambientLastProfileId() : lastProfileId;
  const profile =
    (profileId ? findProfile(document, profileId) : undefined) ??
    (last ? findProfile(document, last) : undefined) ??
    findProfile(document, fallbackProfileId(document, ""));
  if (!profile) {
    return null;
  }
  const models = modelsOf(document, profile.id);
  if (!models.length) {
    return null;
  }
  const remembered = modelId
    ? findModel(document, profile.id, modelId)
    : undefined;
  const model = remembered ?? defaultModelOf(document, profile.id) ?? models[0];
  return { profile, model };
}
