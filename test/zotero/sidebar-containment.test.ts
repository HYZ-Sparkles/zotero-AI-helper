// Q1 验收：AI Helper section 的滚动链隔离与高度撑满；合成 WheelEvent 不触发浏览器
// 默认滚动链，宿主 scrollTop 断言仅作回归保护，真实滚轮手感见 seam2-runbook。
import { createComposer } from "../../src/modules/ui/composer";
import { createSelectionChipRow } from "../../src/modules/ui/selectionChip";
import { createThread } from "../../src/modules/ui/thread";

const XHTML_NS = "http://www.w3.org/1999/xhtml";

function pluginAddonRef(): string {
  const instance = (Zotero as any).ZoteroAIHelper;
  expect(instance, "插件实例未挂到 Zotero 全局").to.exist;
  return instance.data.config.addonRef;
}

function el(doc: Document, tag: string, className = ""): HTMLElement {
  const node = doc.createElementNS(XHTML_NS, tag) as HTMLElement;
  if (className) {
    node.className = className;
  }
  return node;
}

function styleOf(win: any, node: HTMLElement): CSSStyleDeclaration {
  return win.getComputedStyle(node);
}

function containment(win: any, node: HTMLElement): string {
  const style = styleOf(win, node);
  return (
    style.getPropertyValue("overscroll-behavior-y") ||
    style.getPropertyValue("overscroll-behavior")
  );
}

async function loadBaseCss(doc: Document): Promise<HTMLLinkElement> {
  const href = `chrome://${pluginAddonRef()}/content/panel/base.css`;
  const link = doc.createElement("link") as HTMLLinkElement;
  link.rel = "stylesheet";
  link.href = href;
  link.setAttribute("data-zah-sidebar-containment", "1");
  await new Promise<void>((resolve, reject) => {
    link.addEventListener("load", () => resolve(), { once: true });
    link.addEventListener(
      "error",
      () => reject(new Error(`base.css 加载失败：${href}`)),
      { once: true },
    );
    doc.documentElement.append(link);
  });
  expect(link.sheet, "base.css 未在主窗口生效").to.exist;
  await Zotero.Promise.delay(100);
  return link;
}

interface Probe {
  pane: HTMLElement;
  sibling: HTMLElement;
  section: HTMLElement;
  thread: HTMLElement;
  remove(): void;
}

// enableFix=false 时移除 .zah-section，W1 的规则都不生效，作为同一次运行内的对照。
function mountProbe(win: any, enableFix: boolean): Probe {
  const doc: Document = win.document;
  const pane = el(doc, "div");
  pane.id = enableFix
    ? "zah-context-pane-probe-fixed"
    : "zah-context-pane-probe-control";
  pane.style.cssText =
    "position:fixed;top:0;left:-4000px;width:372px;height:600px;overflow-y:auto;";

  const section = el(
    doc,
    "item-pane-custom-section",
    enableFix ? "zah-section" : "zah-section-control",
  );
  section.setAttribute("data-pane", "aipanel");
  const collapsible = el(doc, "collapsible-section");
  const body = el(doc, "div");
  body.setAttribute("data-type", "body");
  const panel = el(doc, "div", "zah-panel");
  const wrap = el(doc, "div", "zah-thread-wrap");
  const thread = el(doc, "div", "zah-thread");
  thread.setAttribute("data-zah", "thread");
  const composer = el(doc, "div", "zah-composer");
  composer.setAttribute("data-zah", "composer");

  for (let i = 0; i < 60; i += 1) {
    const line = el(doc, "p");
    line.textContent = `第 ${i + 1} 段，用于撑出线程自身的滚动高度。`;
    line.style.cssText = "margin:0 0 12px;line-height:20px;";
    thread.append(line);
  }
  composer.textContent = "输入区探针";
  wrap.append(thread);
  panel.append(wrap, composer);
  body.append(panel);
  collapsible.append(body);
  section.append(collapsible);

  const sibling = el(doc, "div", "zah-sibling-section-probe");
  sibling.style.cssText = "height:600px;";
  sibling.textContent = "其他插件 / Info / Notes section 探针";

  pane.append(section, sibling);
  doc.documentElement.append(pane);
  return {
    pane,
    sibling,
    section,
    thread,
    remove() {
      pane.remove();
    },
  };
}

describe("侧边栏滚动隔离与监听器注销（Seam 2a）", function () {
  describe("Q1 侧边栏滚动隔离与高度撑满", function () {
    this.timeout(30000);

    let win: any;
    let styleLink: HTMLLinkElement | null = null;
    let fixed: Probe | null = null;
    let control: Probe | null = null;

    before(async function () {
      win = Zotero.getMainWindow();
      expect(win, "未取到主窗口").to.exist;
      styleLink = await loadBaseCss(win.document);
      fixed = mountProbe(win, true);
      control = mountProbe(win, false);
      await Zotero.Promise.delay(50);
    });

    after(function () {
      fixed?.remove();
      control?.remove();
      styleLink?.remove();
      fixed = null;
      control = null;
      styleLink = null;
    });

    it("最外层 section 建立受高度约束的 flex 列链并隔离滚动", function () {
      const style = styleOf(win, fixed!.section);
      expect(style.display, "section 未成为 flex 容器").to.equal("flex");
      expect(style.flexDirection, "section 不是纵向 flex").to.equal("column");
      expect(
        style.getPropertyValue("overflow-y"),
        "section 未裁剪溢出",
      ).to.equal("hidden");
      expect(containment(win, fixed!.section), "section 未隔离滚动链").to.equal(
        "contain",
      );
      expect(parseFloat(style.height), "section 未撑满宿主高度").to.be.above(
        500,
      );
    });

    it("AI Helper section 撑满宿主视口，兄弟 section 不在视口内", function () {
      const sectionHeight = fixed!.section.getBoundingClientRect().height;
      const paneHeight = fixed!.pane.clientHeight;
      expect(paneHeight, "宿主容器高度量测失败").to.be.above(500);
      expect(
        Math.abs(sectionHeight - paneHeight),
        "AI Helper section 未撑满当前视口",
      ).to.be.at.most(2);
      expect(
        fixed!.sibling.getBoundingClientRect().top,
        "兄弟 section 与 AI Helper 同屏出现",
      ).to.be.at.least(fixed!.pane.getBoundingClientRect().bottom - 1);
    });

    it("线程自身可滚动，且滚动链上各处都有 overscroll-behavior:contain", function () {
      expect(
        fixed!.thread.scrollHeight,
        "线程没有可滚动内容，滚轮会外溢到宿主",
      ).to.be.above(fixed!.thread.clientHeight);
      const nodes = [
        fixed!.section.querySelector(".zah-panel"),
        fixed!.section.querySelector(".zah-thread-wrap"),
        fixed!.section.querySelector(".zah-thread"),
        fixed!.section.querySelector(".zah-composer"),
      ];
      for (const node of nodes) {
        expect(node, "滚动链节点缺失").to.exist;
        expect(
          containment(win, node as HTMLElement),
          `${(node as HTMLElement).className} 未隔离滚动链`,
        ).to.equal("contain");
      }
    });

    it("在 AI Helper 内向上翻动后，宿主 contextPane 的 scrollTop 不变", function () {
      fixed!.pane.scrollTop = 0;
      fixed!.thread.scrollTop = 0;
      fixed!.thread.dispatchEvent(
        new win.WheelEvent("wheel", { bubbles: true, deltaY: -240 }),
      );
      fixed!.thread.dispatchEvent(new win.Event("scroll"));
      expect(fixed!.pane.scrollTop, "滚动外溢到宿主容器").to.equal(0);
      expect(
        fixed!.sibling.getBoundingClientRect().top,
        "上翻后兄弟 section 进入视口",
      ).to.be.at.least(fixed!.pane.getBoundingClientRect().bottom - 1);
    });

    it("对照组：规则未生效时 section 不受高度约束也不隔离滚动", function () {
      const style = styleOf(win, control!.section);
      // Zotero 自带的 item-pane-custom-section 规则也给 flex 列，对照组只比对 W1
      // 独有的约束：裁剪溢出、滚动隔离与高度撑满。
      expect(
        style.getPropertyValue("overflow-y"),
        "对照组意外裁剪了溢出",
      ).not.to.equal("hidden");
      expect(
        containment(win, control!.section),
        "对照组意外也有 containment",
      ).not.to.equal("contain");
      const controlHeight = control!.section.getBoundingClientRect().height;
      const fixedHeight = fixed!.section.getBoundingClientRect().height;
      expect(
        Math.abs(controlHeight - fixedHeight),
        "对照组与修复组高度没有可量测差异",
      ).to.be.above(2);
    });
  });

  describe("W2 监听器注销配对（回归）", function () {
    this.timeout(30000);

    let win: any;

    before(function () {
      win = Zotero.getMainWindow();
      expect(win, "未取到主窗口").to.exist;
    });

    it("createThread 的 dispose 注销全部 root 监听", function () {
      const doc: Document = win.document;
      const root = doc.createElement("div");
      const added: string[] = [];
      const removed: string[] = [];
      const origAdd = root.addEventListener.bind(root);
      const origRemove = root.removeEventListener.bind(root);
      (root as any).addEventListener = (type: string, ...args: any[]) => {
        added.push(type);
        return (origAdd as any)(type, ...args);
      };
      (root as any).removeEventListener = (type: string, ...args: any[]) => {
        removed.push(type);
        return (origRemove as any)(type, ...args);
      };
      const render = createThread(root);
      expect(typeof render, "渲染函数契约被破坏").to.equal("function");
      expect(typeof render.dispose).to.equal("function");
      expect(added.length, "注册的 root 监听不足 5 个").to.be.at.least(5);
      render.dispose();
      expect(removed.slice().sort(), "注册与注销未配对").to.deep.equal(
        added.slice().sort(),
      );
    });

    it("createComposer 与 createSelectionChipRow 的 dispose 可安全调用", function () {
      const doc: Document = win.document;
      const root = doc.createElement("div");
      const render = createComposer(root, {
        onDraft() {},
        onSend() {},
        onStop() {},
      });
      expect(typeof render, "渲染函数契约被破坏").to.equal("function");
      expect(typeof render.dispose).to.equal("function");
      render.dispose();

      const row = createSelectionChipRow(doc.createElement("div"));
      expect(typeof row.dispose).to.equal("function");
      row.dispose();
    });
  });
});
