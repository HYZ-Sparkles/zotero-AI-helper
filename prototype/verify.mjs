// prototype/verify.mjs —— 在 ego-browser 里运行，跑 DESIGN.md §9 的自检项并输出 PASS / FAIL。
//
//   ego-browser nodejs -e "await import('file:///E:/git_program/zotero-AI-helper/prototype/verify.mjs')"
//   加 ?shots 重拍 A 单套截图到 prototype/screens/（已 gitignore；只截侧边栏区域，省 token）
//
// 检查项：令牌（:root 外无硬编码色）· 320/372/620 零横向溢出 · 内容完整性（chip 不被压扁、状态行恒 20px、
// 空 textarea 无竖滚动条）· 打开/提交贴底、上翻即停、回到最新 · `+` 全界面唯一 · 对话列表 popover ·
// 模型菜单 · 流式 → 完成 · 出错行 + /retry · /new · 未知命令 · 划选「问 AI」· IME Enter 不误发 · console 零错误。
// 每项都报测量值；RESULT 行给总结，FAIL 项单独列出。
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const htmlPath = path.join(here, "sidebar.html").split("\\").join("/");
const withShots = new URL(import.meta.url).searchParams.has("shots");
const SHOTS = path.join(here, "screens");
const results = [];
// 浏览器侧函数返回 { ok, ...detail }；这里统一记录
const probe = async (name, fn, arg) => {
  const r = arg === undefined ? await page.evaluate(fn) : await page.evaluate(fn, arg);
  const { ok, ...detail } = r;
  results.push({ name, ok: !!ok, detail });
  return !!ok;
};

// ---------- 静态检查（Node 侧）----------
{
  const src = await fs.readFile(htmlPath, "utf8");
  const css = src.slice(src.indexOf("<style"), src.lastIndexOf("</style>")).replace(/\/\*[\s\S]*?\*\//g, "");
  const rootEnd = css.indexOf("}", css.indexOf(":root"));
  const hits = [...css.slice(rootEnd).matchAll(/#[0-9a-fA-F]{3,8}\b/g)].length;
  results.push({ name: "tokens: :root 之外无硬编码颜色", ok: hits === 0, detail: { hits } });
  const ext = [...src.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]).filter((u) => !u.startsWith("https://registry.npmmirror.com/"));
  results.push({ name: "外链：脚本只允许 npmmirror", ok: ext.length === 0, detail: { others: ext } });
}

// ---------- 浏览器检查 ----------
const task = await taskSpace("prototype verify");
const page = await task.page("p1");
const viewport = (h) => page.cdp("Emulation.setDeviceMetricsOverride", { width: 1440, height: h, deviceScaleFactor: 1, mobile: false });
const open = async () => {
  await page.goto("file:///" + htmlPath);
  await page.waitForSelector("#thread", { state: "visible" });
  await page.waitForFunction(() => window.sidebarProto && document.querySelector("#thread section.round"), undefined, { timeout: 10000 });
  await page.waitForTimeout(600);
  await page.evaluate(() => {
    window.__errs = [];
    addEventListener("error", (e) => __errs.push("error:" + e.message));
    addEventListener("unhandledrejection", (e) => __errs.push("rej:" + ((e.reason && e.reason.message) || e.reason)));
  });
};
const mouseAway = async () => { await page.mouse.move(400, 500); await page.waitForTimeout(150); };
const shot = async (name) => {
  const r = await page.evaluate(() => { const b = document.getElementById("sidebar").getBoundingClientRect(); return { x: Math.round(b.left), y: Math.round(b.top), width: Math.round(b.width), height: Math.round(b.height) }; });
  const { data } = await page.cdp("Page.captureScreenshot", { format: "png", clip: { ...r, scale: 1 } });
  await fs.mkdir(SHOTS, { recursive: true });
  await fs.writeFile(path.join(SHOTS, name + ".png"), Buffer.from(data, "base64"));
};
const streamEnd = () => page.waitForFunction(() => !window.sidebarProto.getStore().stream, undefined, { timeout: 20000 });
const scroll = () => page.evaluate(() => window.sidebarProto.scrollState());

await viewport(900);
await open();

// 1. header 结构
await probe("header：单行 32px、无 twisty、`+` 全界面唯一", () => {
  const h = document.getElementById("sectionHead");
  const d = { headH: h.getBoundingClientRect().height, twisty: !!document.getElementById("twistyBtn"), newConv: document.querySelectorAll('[data-action="new-conv"]').length, children: [...h.children].map((c) => c.id || c.className) };
  return { ok: d.headH === 32 && !d.twisty && d.newConv === 1, ...d };
});

// 2. 三档宽度零溢出 + 320 内容完整性
await probe("320/372/620：sidebar / panel / head / document 零横向溢出", () => {
  const o = {};
  for (const w of [320, 372, 620]) {
    window.sidebarProto.setWidth(w);
    const sb = document.getElementById("sidebar"), p = document.getElementById("panel"), h = document.getElementById("sectionHead");
    o[w] = { sidebar: [sb.scrollWidth, sb.clientWidth], panel: [p.scrollWidth, p.clientWidth], head: [h.scrollWidth, h.clientWidth], doc: document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth };
  }
  const ok = Object.values(o).every((v) => v.sidebar[0] === v.sidebar[1] && v.panel[0] === v.panel[1] && v.head[0] === v.head[1] && v.doc === 0);
  return { ok, ...o };
});
await probe("320：状态行恒 20px、空 textarea 无竖滚动条", () => {
  const ta = document.getElementById("draft"), st = document.querySelector(".status-row");
  const d = { statusH: st.getBoundingClientRect().height, taOverflowY: getComputedStyle(ta).overflowY, taScrollH: ta.scrollHeight, taClientH: ta.clientHeight };
  return { ok: d.statusH === 20 && d.taScrollH === d.taClientH, ...d };
});

// 3. 打开即贴底
const s0 = await scroll();
results.push({ name: "打开即贴底（delta=0, following）", ok: s0.delta === 0 && s0.following && s0.backHidden, detail: s0 });
if (withShots) { await page.evaluate(() => window.sidebarProto.setWidth(372)); await mouseAway(); await shot("A-372-default"); }

// 4. 标题 hover → 对话列表 popover → Esc 回焦
if (withShots) { await page.hover("#convTitleBtn", { label: "hover title" }); await page.waitForTimeout(200); await shot("A-title-hover"); }
await page.click("#convTitleBtn", { label: "open conversation list" });
await page.waitForSelector(".conv-popover", { state: "visible" });
await page.waitForTimeout(250); // 等 popover 入场动画结束再量位置
await probe("对话列表：无头部、无 `+`、有回收站、贴 header 下沿", () => {
  const p = document.querySelector(".conv-popover"), head = document.getElementById("sectionHead").getBoundingClientRect();
  const d = { aria: p.getAttribute("aria-label"), hasHead: !!p.querySelector(".popover-head"), plus: p.querySelectorAll('[data-action="new-conv"]').length, items: p.querySelectorAll('[role="option"]').length, foot: !!p.querySelector(".conv-foot"), top: Math.round(p.getBoundingClientRect().top - head.bottom) };
  return { ok: d.aria === "对话列表" && !d.hasHead && d.plus === 0 && d.items >= 1 && d.foot && d.top === 0, ...d };
});
if (withShots) { await page.waitForTimeout(200); await shot("A-conversation-list"); }
await page.keyboard.press("Escape");
await page.waitForSelector(".conv-popover", { state: "hidden" });
results.push({ name: "Esc 关闭列表后焦点回标题", ok: (await page.evaluate(() => document.activeElement.id)) === "convTitleBtn", detail: {} });

// 5. 模型菜单
await page.click("#modelBtn", { label: "open model menu" });
await page.waitForSelector('[data-action="model-select"]', { state: "visible" });
await probe("模型菜单：≥1 选项、恰 1 选中", () => ({ ok: document.querySelectorAll('[data-action="model-select"]').length >= 1 && document.querySelectorAll('[data-action="model-select"][aria-selected="true"]').length === 1, options: document.querySelectorAll('[data-action="model-select"]').length, selected: document.querySelectorAll('[data-action="model-select"][aria-selected="true"]').length }));
if (withShots) { await page.waitForTimeout(200); await shot("A-model-select"); }
await page.keyboard.press("Escape");
await page.waitForSelector(".model-popover", { state: "hidden" });

// 6. 宽度截图 + 代码块滚动条
if (withShots) {
  await page.evaluate(() => window.sidebarProto.setWidth(320)); await mouseAway(); await page.waitForTimeout(200); await shot("A-320");
  await viewport(620);
  await page.evaluate(() => window.sidebarProto.setWidth(320));
  const box = await page.evaluate(() => { const r = document.getElementById("thread").getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; });
  await page.mouse.move(box.x, box.y);
  await page.mouse.wheel(0, -600, { label: "scroll thread up" });
  await page.waitForTimeout(500);
  await probe("320 代码块：自定义 8px 滚动条、无箭头", () => {
    const thread = document.getElementById("thread"), pre = document.querySelector("#thread pre");
    const d = () => pre.getBoundingClientRect().bottom - thread.getBoundingClientRect().top;
    thread.scrollTop = thread.scrollHeight; const atMax = d(); thread.scrollTop -= (22 - atMax);
    const sb = getComputedStyle(pre, "::-webkit-scrollbar");
    return { ok: sb.height === "8px" && getComputedStyle(pre, "::-webkit-scrollbar-thumb").backgroundColor !== "rgba(0, 0, 0, 0)", preBottom: Math.round(d()), scrollbarH: sb.height, thumb: getComputedStyle(pre, "::-webkit-scrollbar-thumb").backgroundColor, radius: getComputedStyle(pre, "::-webkit-scrollbar-thumb").borderRadius };
  });
  await page.waitForTimeout(300); await mouseAway(); await shot("A-320-codeblock");
  await viewport(900);
  await page.evaluate(() => window.sidebarProto.setWidth(620)); await mouseAway(); await page.waitForTimeout(200); await shot("A-620");
  await page.evaluate(() => { window.sidebarProto.setWidth(372); document.getElementById("thread").scrollTop = 1e6; });
  await mouseAway(); await page.waitForTimeout(200);
}

// 7. 流式：提交后跟随、光标、结束后落到一轮
await page.fill("#draft", "把这一页的公式再讲一遍");
await page.click("#sendBtn", { label: "send question" });
await page.waitForTimeout(350);
const st = await page.evaluate(() => ({ caret: !!document.querySelector(".stream-caret"), streaming: !!window.sidebarProto.getStore().stream, ...window.sidebarProto.scrollState() }));
results.push({ name: "提交后流式：光标在、跟随贴底", ok: st.caret && st.streaming && st.following && st.delta <= 1, detail: st });
if (withShots) { await page.evaluate(() => window.sidebarProto.pauseStream()); await mouseAway(); await shot("A-streaming"); await page.click("#sendBtn", { label: "stop stream" }); }
await streamEnd();
results.push({ name: "流式结束落成一轮回答", ok: (await page.evaluate(() => document.querySelectorAll("#thread section.round").length)) === 5, detail: {} });

// 8. 上翻即停 → 回到最新
const tb = await page.evaluate(() => { const r = document.getElementById("thread").getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; });
await page.mouse.move(tb.x, tb.y);
await page.mouse.wheel(0, -400, { label: "scroll up in thread" });
await page.waitForTimeout(400);
const su = await scroll();
results.push({ name: "用户上翻即停、显「回到最新」", ok: su.following === false && su.backHidden === false, detail: su });
await page.click("#backLatest", { label: "back to latest" });
let backOk = true;
try { await page.waitForFunction(() => { const s = window.sidebarProto.scrollState(); return s.delta <= 1 && s.following; }, undefined, { timeout: 3000 }); } catch { backOk = false; }
results.push({ name: "点「回到最新」平滑滚到底", ok: backOk, detail: await scroll() });

// 9. 出错行 + /retry
if (withShots) { await open(); }
await page.click('[data-action="toggle-scenario"][data-s="failNext"]', { label: "arm next request failure" });
await page.fill("#draft", "这条会失败");
await page.click("#sendBtn", { label: "send failing question" });
await page.waitForSelector(".error-row", { state: "visible", timeout: 10000 });
await page.waitForTimeout(300);
results.push({ name: "请求失败：出错行留在线程、贴底", ok: (await scroll()).delta <= 1, detail: await scroll() });
const before = await page.evaluate(() => ({ rounds: document.querySelectorAll("#thread section.round").length, errors: document.querySelectorAll(".error-row").length }));
if (withShots) { await mouseAway(); await shot("A-error-stopped"); }
await page.fill("#draft", "/retry");
await page.click("#sendBtn", { label: "retry with /retry" });
await page.waitForTimeout(300);
await probe("/retry：撤回最后一轮（出错行 -1）、问题回填输入框并聚焦，不自动重发", (b) => { const d = { errorRows: document.querySelectorAll(".error-row").length, draft: document.getElementById("draft").value, active: document.activeElement.id, rounds: document.querySelectorAll("#thread section.round").length }; return { ok: d.errorRows === b.errors - 1 && d.rounds === b.rounds - 1 && d.draft === "这条会失败" && d.active === "draft", ...d }; }, before);

// 10. /new 与未知命令
await page.fill("#draft", "/new");
await page.click("#sendBtn", { label: "new conversation via /new" });
await page.waitForTimeout(300);
results.push({ name: "/new → 空状态、标题「新对话」", ok: await page.evaluate(() => !!document.querySelector(".empty-state") && document.getElementById("convTitleText").textContent === "新对话" && document.querySelectorAll("#thread section.round").length === 0), detail: {} });
await page.fill("#draft", "/foo");
await page.click("#sendBtn", { label: "unknown command" });
await page.waitForTimeout(200);
results.push({ name: "未知命令：输入框下方提示「未知命令 /foo」且不发送", ok: await page.evaluate(() => { const c = document.getElementById("cmdLine"); return !c.hidden && c.textContent === "未知命令 /foo" && document.querySelectorAll("#thread section.round").length === 0; }), detail: {} });

// 11. 划选「问 AI」：chip 就位、不被压扁、聚焦
await probe("划选「问 AI」：chip 就位（320 下 >40px）、焦点到输入框", () => {
  window.sidebarProto.setWidth(320);
  const st = window.sidebarProto.getStore();
  st.pendingSelection = { page: 3, text: "缩放点积注意力把 Q 和 K 的点积除以 sqrt(d_k)" };
  document.getElementById("askAiBtn").click();
  const chip = document.querySelector("#chipsRow .chip-text");
  const d = { chip: chip ? chip.textContent : null, chipW: chip ? Math.round(chip.getBoundingClientRect().width) : 0, active: document.activeElement.id };
  window.sidebarProto.setWidth(372);
  return { ok: d.chip === "选中文字 · 第 3 页" && d.chipW > 40 && d.active === "draft", ...d };
});

// 12. IME：组合中 Enter 不发送；真正 Enter 发送
await page.evaluate(() => { const ta = document.getElementById("draft"); ta.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing: true })); });
await page.waitForTimeout(300);
results.push({ name: "IME 组合中 Enter 不发送", ok: (await page.evaluate(() => document.querySelectorAll("#thread section.round").length)) === 0, detail: {} });
await page.fill("#draft", "正常发送");
await page.press("#draft", "Enter");
await page.waitForTimeout(300);
results.push({ name: "真正 Enter 发送", ok: (await page.evaluate(() => document.querySelectorAll("#thread section.round").length)) === 1, detail: {} });
await streamEnd();

// 13. `+` 新建
await page.click("#newConvBtn", { label: "new conversation" });
await page.waitForTimeout(200);
results.push({ name: "`+` 新建：空状态、贴底", ok: await page.evaluate(() => !!document.querySelector(".empty-state") && window.sidebarProto.scrollState().delta === 0), detail: {} });

// 14. console
const errList = await page.evaluate(() => window.__errs);
results.push({ name: "console 零错误 / 零未处理 rejection", ok: errList.length === 0, detail: errList });

// ---------- 输出 ----------
const fails = results.filter((r) => !r.ok);
for (const r of results) console.log((r.ok ? "PASS " : "FAIL ") + r.name + (Object.keys(r.detail).length ? "  " + JSON.stringify(r.detail) : ""));
console.log(`RESULT: ${fails.length ? "FAIL" : "PASS"} ${results.length - fails.length}/${results.length}` + (withShots ? `  shots→${SHOTS}` : ""));
await task.finish({ keep: [] });
