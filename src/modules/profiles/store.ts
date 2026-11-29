import {
  isolateCorruptFile,
  pluginDataPath,
  readJSONFile,
  writeJSONFileAtomic,
} from "../storage/file";
import type { ProfilesDocument } from "./schema";
import { emptyProfilesDocument, PROFILES_SCHEMA_VERSION } from "./schema";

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
  if (!parsed || parsed.schemaVersion !== PROFILES_SCHEMA_VERSION) {
    return emptyProfilesDocument();
  }
  return { ...emptyProfilesDocument(), ...parsed };
}

export async function writeProfiles(document: ProfilesDocument): Promise<void> {
  await writeJSONFileAtomic(profilesPath(), {
    ...document,
    schemaVersion: PROFILES_SCHEMA_VERSION,
  });
}
