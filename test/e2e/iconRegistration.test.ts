// e2e #113：注册给 Zotero 的图标地址——section 的 header / sidenav 与偏好面板。
describe("#113 注册给 Zotero 的图标地址", function () {
  this.timeout(30000);

  function pluginInstance(): any {
    const instance = (Zotero as any).ZoteroAIHelper;
    expect(instance, "插件实例未挂到 Zotero 全局").to.exist;
    return instance;
  }

  function iconURI(name: string): string {
    return `chrome://${pluginInstance().data.config.addonRef}/content/icons/${name}`;
  }

  function registeredSection(): any {
    const addonID = pluginInstance().data.config.addonID;
    const options = (Zotero.ItemPaneManager as any).customSectionData?.options;
    expect(options, "Zotero 没有自定义 section 注册表").to.be.an("array");
    const registered = options.filter(
      (option: any) => option.pluginID === addonID,
    );
    expect(registered, "AI Helper section 未注册").to.have.lengthOf(1);
    return registered[0];
  }

  function registeredPane(): any {
    const addonID = pluginInstance().data.config.addonID;
    const pane = Zotero.PreferencePanes.pluginPanes.find(
      (candidate: any) => candidate.pluginID === addonID,
    );
    expect(pane, "插件没有注册偏好面板").to.exist;
    return pane;
  }

  it("section 的 header 与 sidenav 是 16 / 20 的浅深两套 SVG", function () {
    const section = registeredSection();
    expect(section.header?.icon, "header 不是 16 的浅色 SVG").to.equal(
      iconURI("icon-16.svg"),
    );
    expect(section.header?.darkIcon, "header 不是 16 的深色 SVG").to.equal(
      iconURI("icon-16-dark.svg"),
    );
    expect(section.sidenav?.icon, "sidenav 不是 20 的浅色 SVG").to.equal(
      iconURI("icon-20.svg"),
    );
    expect(section.sidenav?.darkIcon, "sidenav 不是 20 的深色 SVG").to.equal(
      iconURI("icon-20-dark.svg"),
    );
  });

  it("偏好面板注册的 image 是单色 SVG", function () {
    expect(registeredPane().image, "偏好面板的 image 不是单色 SVG").to.equal(
      iconURI("icon-prefs.svg"),
    );
  });

  it("注册的图标地址都指向真实存在的 SVG 资源", async function () {
    const section = registeredSection();
    const uris: string[] = [
      section.header.icon,
      section.header.darkIcon,
      section.sidenav.icon,
      section.sidenav.darkIcon,
      registeredPane().image,
    ];
    for (const uri of uris) {
      let resource: string | null = null;
      try {
        resource = await Zotero.File.getResourceAsync(uri);
      } catch {
        resource = null;
      }
      expect(resource, `${uri} 读不出 SVG 文本`).to.be.a("string");
      expect(resource, `${uri} 不是 SVG`).to.contain("<svg");
    }
  });
});
