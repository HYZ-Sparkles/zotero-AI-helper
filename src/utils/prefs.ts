import { config } from "../../package.json";
import { hostStorage } from "../modules/storage/hostStorage";

type PluginPrefsMap = _ZoteroTypes.Prefs["PluginPrefsMap"];

const PREFS_PREFIX = config.prefsPrefix;

export function getPref<K extends keyof PluginPrefsMap>(key: K) {
  return hostStorage().prefs.get(`${PREFS_PREFIX}.${key}`) as PluginPrefsMap[K];
}

export function setPref<K extends keyof PluginPrefsMap>(
  key: K,
  value: PluginPrefsMap[K],
) {
  hostStorage().prefs.set(`${PREFS_PREFIX}.${key}`, value);
}

export function clearPref(key: string) {
  hostStorage().prefs.clear(`${PREFS_PREFIX}.${key}`);
}
