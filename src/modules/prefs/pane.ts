import { getString } from "../../utils/locale";

let paneID: string | undefined;

async function register(): Promise<void> {
  paneID = await Zotero.PreferencePanes.register({
    pluginID: addon.data.config.addonID,
    src: `${rootURI}content/preferences.xhtml`,
    label: getString("prefs-title"),
    image: `chrome://${addon.data.config.addonRef}/content/icons/icon-prefs.svg`,
  });
}

function unregister(): void {
  if (paneID) {
    Zotero.PreferencePanes.unregister(paneID);
    paneID = undefined;
  }
}

const prefsPane = { id: "prefsPane", register, unregister };

export default prefsPane;
