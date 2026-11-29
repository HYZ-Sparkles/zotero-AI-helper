// Seam 2a：在真实 Zotero（隔离 profile / data）里由 `npm test` 触发的 mocha 用例。
// 手工场景清单见 docs/agents/seam2-runbook.md。
const addonInstance = "ZoteroAIHelper";

function pluginInstance(): any {
  const instance = (Zotero as any)[addonInstance];
  expect(instance, "插件实例未挂到 Zotero 全局").to.exist;
  return instance;
}

describe("AI Helper 侧载冒烟", function () {
  it("插件完成初始化", async function () {
    const instance = pluginInstance();
    await Zotero.Promise.delay(200);
    expect(instance.data.initialized).to.equal(true);
  });

  it("Reader section 已注册且带 sidenav 入口", function () {
    const instance = pluginInstance();
    const options = Zotero.ItemPaneManager.customSectionData.options;
    const registered = options.filter(
      (option: any) => option.pluginID === instance.data.config.addonID,
    );
    expect(registered, "未注册任何 section").to.have.lengthOf.at.least(1);
    expect(registered[0].sidenav?.l10nID).to.be.a("string");
    expect(registered[0].header?.l10nID).to.be.a("string");
  });

  it("偏好面板已注册", function () {
    const instance = pluginInstance();
    const panes = Zotero.PreferencePanes.pluginPanes;
    const ours = panes.filter(
      (pane: any) => pane.pluginID === instance.data.config.addonID,
    );
    expect(ours).to.have.lengthOf.at.least(1);
  });
});
