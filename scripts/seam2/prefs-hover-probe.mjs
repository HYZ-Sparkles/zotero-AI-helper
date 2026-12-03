// #31 复验脚本：在真实 Zotero（非 headless，隔离 profile .scaffold/probe/）里打开插件偏好面板，
// 用真实 OS 指针悬停「接口地址」预设下拉与它打开的原生弹层，记录宿主侧证据：
// select 的过渡事件、弹层 DOM 重建次数、悬停高亮的背景色采样。
// 只读不写用户主 profile；证据 JSON 写到 .seam2/prefs-hover/<PROBE_TAG>.json（gitignored）。
// 用法：npm run build && PROBE_TAG=before node scripts/seam2/prefs-hover-probe.mjs
// 它给出的是「真实宿主 + 真实指针 + 真实弹层」的旁证；人手观感仍按 seam2 runbook 记「需手工」。
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
import { resolve } from "node:path";

const ROOT = process.cwd();
const MAIN_ENV = "E:/git_program/zotero-AI-helper/.env";
const BIN =
  process.env.ZOTERO_PLUGIN_ZOTERO_BIN_PATH ??
  (existsSync(MAIN_ENV)
    ? readFileSync(MAIN_ENV, "utf8").match(
        /^\s*ZOTERO_PLUGIN_ZOTERO_BIN_PATH\s*=\s*(.+?)\s*$/m,
      )?.[1]
    : undefined);
const PROFILE = resolve(ROOT, ".scaffold/probe/profile");
const DATA = resolve(ROOT, ".scaffold/probe/data");
const ADDON = resolve(ROOT, ".scaffold/build/addon");
const OUT = resolve(ROOT, ".seam2/prefs-hover");
const TAG = process.env.PROBE_TAG ?? "run";
const ADDON_ID = "zotero-ai-helper@local.invalid";

function fail(message) {
  console.error(`probe: ${message}`);
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((r) => {
    const s = createServer(() => {});
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => r(p));
    });
  });
}

/** 真实 OS 指针：SetCursorPos 让 Windows 把 mousemove 发给指针下的窗口（含原生弹层）。 */
function cursorScript() {
  return resolve(OUT, "cursor.ps1");
}

function writeCursorScript() {
  writeFileSync(
    cursorScript(),
    [
      "param([int]$X, [int]$Y)",
      "Add-Type -AssemblyName System.Windows.Forms",
      'Add-Type @"',
      "using System;",
      "using System.Runtime.InteropServices;",
      "public class ZahCursor {",
      '  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);',
      "}",
      '"@',
      "[ZahCursor]::SetCursorPos($X, $Y) | Out-Null",
      "Start-Sleep -Milliseconds 30",
      "$p = [System.Windows.Forms.Cursor]::Position",
      'Write-Output ($p.X.ToString() + "," + $p.Y)',
      "",
    ].join("\n"),
  );
}

// 与 zotero-plugin-scaffold 的 Test.prefs 同一组隔离 pref。
const BASE_PREFS = {
  "extensions.experiments.enabled": true,
  "extensions.autoDisableScopes": 0,
  "devtools.debugger.remote-enabled": true,
  "devtools.debugger.remote-websocket": true,
  "devtools.debugger.prompt-connection": false,
  "app.update.enabled": false,
  "extensions.zotero.sync.server.compressData": false,
  "extensions.zotero.automaticScraperUpdates": false,
  "extensions.zotero.debug.log": 5,
  "extensions.zotero.debug.level": 5,
  "extensions.zotero.debug.time": 5,
  "extensions.zotero.firstRun.skipFirefoxProfileAccessCheck": true,
  "extensions.zotero.firstRunGuidance": false,
  "extensions.zotero.firstRun2": false,
  "extensions.zotero.reportTranslationFailure": false,
  "extensions.zotero.httpServer.enabled": true,
  "extensions.zotero.httpServer.port": 23119,
  "extensions.zotero.httpServer.localAPI.enabled": true,
  "extensions.zotero.backup.numBackups": 0,
  "extensions.zotero.sync.autoSync": false,
  "extensions.zoteroMacWordIntegration.installed": true,
  "extensions.zoteroMacWordIntegration.skipInstallation": true,
  "extensions.zoteroWinWordIntegration.skipInstallation": true,
  "extensions.zoteroOpenOfficeIntegration.skipInstallation": true,
};

/**
 * 最小 Firefox RDP 客户端：`<len>:<json>` 帧，与 scaffold 的 MessagingClient 同协议。
 * Zotero 主窗口不在 listTabs 里，求值要走 root → getProcess(0) → getTarget 拿父进程 console actor。
 */
async function connectRDP(port) {
  const conn = createConnection({ port, host: "127.0.0.1" });
  await new Promise((res, rej) => {
    conn.once("connect", res);
    conn.once("error", rej);
  });
  await sleep(300);
  let buf = Buffer.alloc(0);
  let greeted = false;
  const active = new Map();
  const results = new Map();
  conn.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const colon = buf.indexOf(":");
      if (colon < 0) return;
      const len = Number(buf.slice(0, colon).toString());
      if (buf.length < colon + 1 + len) return;
      const msg = JSON.parse(buf.slice(colon + 1, colon + 1 + len).toString());
      buf = buf.slice(colon + 1 + len);
      const from = msg.from ?? "root";
      if (!greeted && from === "root" && msg.applicationType) {
        greeted = true;
        continue;
      }
      if (msg.type === "evaluationResult") {
        results.set(msg.resultID, msg);
      }
      if (active.has(from)) {
        active.get(from)(msg);
        active.delete(from);
      }
    }
  });
  const request = (type, props = {}, to = "root") =>
    new Promise((res) => {
      const msg = { to, type, ...props };
      active.set(to, res);
      const s = JSON.stringify(msg);
      conn.write(`${Buffer.byteLength(s)}:${s}`);
    });
  return { request, results, close: () => conn.end() };
}

async function main() {
  if (!BIN) fail("找不到 ZOTERO_PLUGIN_ZOTERO_BIN_PATH");
  if (!existsSync(resolve(ADDON, "manifest.json"))) {
    fail("缺少构建产物，先 npm run build");
  }
  for (const dir of [PROFILE, DATA, OUT]) {
    mkdirSync(dir, { recursive: true });
  }
  writeCursorScript();
  writeFileSync(
    resolve(PROFILE, "prefs.js"),
    Object.entries(BASE_PREFS)
      .map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`)
      .join("\n") + "\n",
  );

  const { execFileSync } = await import("node:child_process");
  const setCursor = (x, y) => {
    try {
      return execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-ExecutionPolicy",
          "Bypass",
          "-File",
          cursorScript(),
          String(x),
          String(y),
        ],
        { encoding: "utf8" },
      ).trim();
    } catch (error) {
      return `cursor failed: ${String(error).slice(0, 120)}`;
    }
  };
  const cursorNow = () => {
    try {
      return execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          "Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; Write-Output ($p.X.ToString() + ',' + $p.Y)",
        ],
        { encoding: "utf8" },
      ).trim();
    } catch {
      return "";
    }
  };
  const originalCursor = cursorNow();

  const port = await freePort();
  const env = { ...process.env, XPCOM_DEBUG_BREAK: "stack" };
  if (process.env.PROBE_HEADLESS) {
    env.MOZ_HEADLESS = "1";
  } else {
    delete env.MOZ_HEADLESS;
  }
  const child = spawn(
    BIN,
    [
      "--purgecaches",
      "no-remote",
      "-profile",
      PROFILE,
      "--dataDir",
      DATA,
      "-start-debugger-server",
      String(port),
    ],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  const zlog = [];
  child.stdout.on("data", (d) => zlog.push(String(d)));
  child.stderr.on("data", (d) => zlog.push(String(d)));
  // Windows 上 SIGTERM 不保证结束整棵进程树，用 taskkill 兜底
  const kill = () => {
    try {
      if (process.platform === "win32" && child.pid) {
        spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          stdio: "ignore",
        });
      } else {
        child.kill();
      }
    } catch {
      // 进程可能已经退出
    }
  };
  process.on("exit", kill);

  let rdp;
  for (let i = 0; i < 90 && !rdp; i++) {
    await sleep(500);
    try {
      rdp = await connectRDP(port);
    } catch {
      // 端口还没起来，继续等
    }
  }
  if (!rdp) {
    kill();
    fail("Zotero 调试端口 45s 内未就绪");
  }

  const root = await rdp.request("getRoot");
  await rdp.request(
    "installTemporaryAddon",
    { addonPath: ADDON },
    root.addonsActor,
  );
  let consoleActor = "";
  let ready = false;
  for (let i = 0; i < 40 && !ready; i++) {
    await sleep(500);
    const pd = await rdp.request("getProcess", { id: 0 });
    const target = await rdp.request(
      "getTarget",
      {},
      pd.processDescriptor.actor,
    );
    consoleActor = target.process?.consoleActor ?? "";
    if (!consoleActor) continue;
    ready =
      (await evalIn("!!(Zotero.ZoteroAIHelper?.data?.initialized)")).result ===
      true;
  }
  if (!ready) {
    kill();
    fail("插件 20s 内未完成 startup");
  }

  const steps = [];
  async function evalIn(expression) {
    const started = await rdp.request(
      "evaluateJSAsync",
      { text: expression, eager: false, bindings: [], line: 1, column: 0 },
      consoleActor,
    );
    for (let i = 0; i < 200; i++) {
      if (rdp.results.has(started.resultID)) {
        return rdp.results.get(started.resultID);
      }
      await sleep(50);
    }
    return { timeout: true };
  }
  const step = async (label, expression) => {
    const r = await evalIn(expression);
    steps.push({
      label,
      hasException: r.hasException,
      exceptionMessage: r.exceptionMessage,
      result: r.result,
    });
    console.log(`[${label}]`, String(r.result).slice(0, 600));
    return r;
  };
  const json = async (label, expression) => {
    const r = await step(label, expression);
    try {
      return JSON.parse(String(r.result));
    } catch {
      return null;
    }
  };

  try {
    await step(
      "open pane",
      `(() => {
        const pane = Zotero.PreferencePanes.pluginPanes.find(p => p.pluginID === "${ADDON_ID}");
        Zotero.__probeWin = Zotero.Utilities.Internal.openPreferences(pane.id);
        Zotero.__probeWin.focus();
        return "opened";
      })()`,
    );
    for (let i = 0; i < 80; i++) {
      const r = await step(
        "wait pane",
        `(() => {
          const w = Zotero.__probeWin;
          if (!w || w.closed) return "closed";
          const slot = w.document.getElementById("zah-connection-slot");
          if (!slot || slot.children.length < 5) return "mounting";
          const selects = slot.querySelectorAll("select");
          if (!selects.length || selects[0].options.length === 0) return "filling";
          return "ready";
        })()`,
      );
      if (r.result === "ready") break;
      await sleep(250);
    }

    await json(
      "select facts",
      `(() => {
        const w = Zotero.__probeWin;
        const sel = Array.from(w.document.querySelectorAll("#zah-connection-slot select"))
          .find(s => Array.from(s.options).some(o => o.value === "__custom__"));
        Zotero.__probeSel = sel;
        const cs = w.getComputedStyle(sel);
        return JSON.stringify({
          transitionProperty: cs.transitionProperty,
          transitionDuration: cs.transitionDuration,
          background: cs.backgroundColor,
          dpr: w.devicePixelRatio,
        });
      })()`,
    );

    // 记录 select 上的过渡事件与弹层 DOM 重建
    await step(
      "instrument",
      `(() => {
        const w = Zotero.__probeWin;
        const sel = Zotero.__probeSel;
        const log = Zotero.__probeLog = { runs: [], ends: 0, cancels: 0, popupMut: 0, samples: [] };
        sel.addEventListener("transitionrun", (e) => log.runs.push(e.propertyName));
        sel.addEventListener("transitionend", () => log.ends++);
        sel.addEventListener("transitioncancel", () => log.cancels++);
        return "instrumented";
      })()`,
    );

    // 悬停已展开的下拉（真实指针）：记录背景采样
    const selectRect = await json(
      "select rect",
      `(() => {
        const w = Zotero.__probeWin;
        const r = Zotero.__probeSel.getBoundingClientRect();
        return JSON.stringify({ dpr: w.devicePixelRatio, x: w.mozInnerScreenX + r.left + 40, y: w.mozInnerScreenY + r.top + r.height / 2 });
      })()`,
    );
    const cursorAtSelect = setCursor(
      Math.round(selectRect.x * selectRect.dpr),
      Math.round(selectRect.y * selectRect.dpr),
    );
    await sleep(400);
    await step(
      "hover closed select",
      `(() => {
        const w = Zotero.__probeWin;
        const log = Zotero.__probeLog;
        const sel = Zotero.__probeSel;
        return JSON.stringify({ cursor: "${cursorAtSelect}", hover: sel.matches(":hover"), runs: log.runs.slice(), ends: log.ends, cancels: log.cancels, background: w.getComputedStyle(sel).backgroundColor });
      })()`,
    );

    // 打开原生弹层（DOM 层点击，弹层不因这次点击关闭），随后用真实指针悬停弹层选项
    await step(
      "open dropdown",
      `(() => {
        const w = Zotero.__probeWin;
        const sel = Zotero.__probeSel;
        const r = sel.getBoundingClientRect();
        const x = Math.round(r.left + 40), y = Math.round(r.top + r.height / 2);
        w.windowUtils.sendMouseEvent("mousemove", x, y, 0, 0, 0, false, 0, 0);
        w.windowUtils.sendMouseEvent("mousedown", x, y, 0, 1, 0, false, 0, 0);
        w.windowUtils.sendMouseEvent("mouseup", x, y, 0, 1, 0, false, 0, 0);
        return JSON.stringify({ open: sel.matches(":open") });
      })()`,
    );
    await sleep(600);

    const popupInfo = await json(
      "popup geometry",
      `(() => {
        const w = Zotero.__probeWin;
        const popup = w.document.getElementById("ContentSelectDropdownPopup");
        if (!popup) return JSON.stringify({ missing: true });
        const items = Array.from(popup.children).filter(c => c.tagName === "menuitem");
        const r = items[2].getBoundingClientRect();
        const outer = popup.getOuterScreenRect();
        return JSON.stringify({
          state: popup.state,
          outerScreenRect: [outer.left, outer.top, outer.width, outer.height],
          itemCount: items.length,
          activeItems: items.map((it, i) => it.getAttribute("_moz-menuactive") ? i : null).filter(v => v !== null),
          target: { dpr: w.devicePixelRatio, x: w.mozInnerScreenX + r.left + r.width / 2, y: w.mozInnerScreenY + r.top + r.height / 2 },
        });
      })()`,
    );
    if (!popupInfo || popupInfo.missing) {
      steps.push({
        label: "popup",
        hasException: true,
        exceptionMessage: "弹层节点不存在",
      });
    } else {
      await step(
        "watch popup",
        `(() => {
          const w = Zotero.__probeWin;
          const popup = w.document.getElementById("ContentSelectDropdownPopup");
          const log = Zotero.__probeLog;
          log.runs.length = 0;
          log.ends = 0;
          log.cancels = 0;
          log.popupMut = 0;
          log.samples = [];
          log.mo = new w.MutationObserver((list) => { log.popupMut += list.length; });
          log.mo.observe(popup, { childList: true, subtree: true, attributes: true });
          return "watching";
        })()`,
      );
      setCursor(
        Math.round(popupInfo.target.x * popupInfo.target.dpr),
        Math.round(popupInfo.target.y * popupInfo.target.dpr),
      );
      for (let i = 0; i < 12; i++) {
        await sleep(100);
        const cursorAtPopup = cursorNow();
        const sample = await json(
          `hover sample ${i}`,
          `(() => {
            const w = Zotero.__probeWin;
            const log = Zotero.__probeLog;
            const popup = w.document.getElementById("ContentSelectDropdownPopup");
            const items = popup ? Array.from(popup.children).filter(c => c.tagName === "menuitem") : [];
            log.samples.push(w.getComputedStyle(Zotero.__probeSel).backgroundColor);
            return JSON.stringify({
              cursor: "${cursorAtPopup}",
              hover: Zotero.__probeSel.matches(":hover"),
              runs: log.runs.length,
              ends: log.ends,
              cancels: log.cancels,
              popupMut: log.popupMut,
              activeItems: items.map((it, idx) => it.getAttribute("_moz-menuactive") ? idx : null).filter(v => v !== null),
              background: log.samples[log.samples.length - 1],
            });
          })()`,
        );
        if (sample)
          steps.push({
            label: `hover sample ${i}`,
            result: JSON.stringify(sample),
          });
      }
      await step(
        "stop watching",
        `(() => {
          const log = Zotero.__probeLog;
          log.mo?.disconnect();
          const distinct = Array.from(new Set(log.samples));
          return JSON.stringify({ runs: log.runs.length, runProperties: Array.from(new Set(log.runs)), ends: log.ends, cancels: log.cancels, popupMut: log.popupMut, distinctBackgrounds: distinct.length });
        })()`,
      );
      await step(
        "close dropdown",
        `(() => {
          const w = Zotero.__probeWin;
          w.document.getElementById("ContentSelectDropdownPopup")?.hidePopup?.();
          return "hidden";
        })()`,
      );
    }
  } finally {
    if (originalCursor) {
      setCursor(...originalCursor.split(",").map(Number));
    }
    await evalIn(
      `(() => { try { Zotero.__probeWin?.close(); } catch {} ; return "closed"; })()`,
    );
    writeFileSync(
      resolve(OUT, `${TAG}.json`),
      JSON.stringify({ bin: BIN, addon: ADDON, steps }, null, 2),
    );
    writeFileSync(resolve(OUT, `${TAG}-zotero.log`), zlog.join(""));
    rdp.close();
    kill();
  }
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
