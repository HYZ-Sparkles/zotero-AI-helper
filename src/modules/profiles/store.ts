import { getPref, setPref } from "../../utils/prefs";
import {
  isolateCorruptFile,
  pluginDataPath,
  readJSONFile,
  writeJSONFileAtomic,
} from "../storage/file";
import type { ProfilesDocument } from "./schema";
import {
  emptyProfilesDocument,
  normalizeProfilesDocument,
  PROFILES_SCHEMA_VERSION,
} from "./schema";

export function profilesPath(): string {
  return pluginDataPath("profiles.json");
}

export async function readProfiles(): Promise<ProfilesDocument> {
  const path = profilesPath();
  let parsed: ProfilesDocument | null;
  try {
    parsed = await readJSONFile<ProfilesDocument>(path);
  } catch {
    await isolateCorruptFile(path);
    return emptyProfilesDocument();
  }
  // 旧版本文档要读进来才能迁移；未知版本（更新或损坏）不猜，当作空配置处理。
  const version =
    parsed && typeof parsed.schemaVersion === "number"
      ? parsed.schemaVersion
      : 0;
  if (!parsed || version < 1 || version > PROFILES_SCHEMA_VERSION) {
    return emptyProfilesDocument();
  }
  return normalizeProfilesDocument(parsed);
}

export async function writeProfiles(document: ProfilesDocument): Promise<void> {
  await writeJSONFileAtomic(profilesPath(), {
    ...document,
    schemaVersion: PROFILES_SCHEMA_VERSION,
  });
}

/** 全局上次使用配置只存这一处标量，不进 profiles 文档。 */
export function readLastProfileId(): string {
  const value = getPref("lastProfileId");
  return typeof value === "string" ? value : "";
}

export function writeLastProfileId(profileId: string): void {
  setPref("lastProfileId", profileId);
}
