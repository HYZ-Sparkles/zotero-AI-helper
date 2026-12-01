#!/usr/bin/env node
/* global console, process */
// 一次性交互原型的可测量验证：
// 1) 从 HTML 抽出纯状态模块，在 node 里直接跑 reducer 断言；
// 2) 用 Edge headless 渲染并测量 480 / 620 / 760 面板宽度下的溢出与控件重叠；
// 3) 用 Edge headless 载入原型，靠真实 DOM 点击驱动同一套 UI，读回驱动结果。
// 只读原型文件，不启动 Zotero、不联网、不写截图。
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const prototypePath = join(here, "preferences-interaction-prototype.html");

const checks = [];
const failures = [];

function check(name, ok, detail) {
  checks.push({ name, ok: !!ok, detail: detail === undefined ? "" : detail });
  if (!ok) failures.push(`${name}${detail ? `：${detail}` : ""}`);
}

if (!existsSync(prototypePath)) {
  console.error(`verify: 缺少被测文件 ${prototypePath}`);
  process.exit(1);
}

const html = readFileSync(prototypePath, "utf8");

/* ---------- 1. 纯状态模块断言 ---------- */

const moduleCode =
  html.match(/<script id="state-module">([\s\S]*?)<\/script>/)?.[1] ?? "";
if (!moduleCode) {
  console.error('verify: 找不到 <script id="state-module"> 状态模块');
  process.exit(1);
}
new Function(moduleCode)();
const P = globalThis.PrefsState;

function apply(state, ...actions) {
  return actions.reduce((acc, action) => P.reduce(acc, action), state);
}

/* --- 空配置：直接落在普通新建表单，没有特殊工作区 --- */
const firstRun = P.createInitialState("firstRun");
check("空配置没有供应商配置", firstRun.profiles.length === 0);
check("空配置草稿是新建", firstRun.draft.kind === "new");
check(
  "空配置状态没有引导字段",
  !JSON.stringify(firstRun).includes("setup") &&
    !JSON.stringify(firstRun).includes("setupDone") &&
    !JSON.stringify(firstRun).includes("setupTest"),
);
check(
  "空配置直接显示新建表单的保存栏",
  P.select.saveBarVisible(firstRun) === true,
);
check(
  "空配置没有可拉取的供应商配置",
  P.select.activeProfile(firstRun) === null,
);

const emptySave = P.reduce(firstRun, { type: "draft/save" });
check(
  "空表单保存被校验拦下",
  emptySave.profiles.length === 0 &&
    Object.keys(emptySave.draft.errors).length === 3,
  JSON.stringify(emptySave.draft.errors),
);

const named = P.reduce(firstRun, {
  type: "draft/change",
  field: "name",
  value: "我的 DeepSeek",
});
check("改名后出现未保存更改", P.select.draftDirty(named) === true);
const preset = P.reduce(named, { type: "draft/preset", presetId: "deepseek" });
check(
  "预设填好接口地址",
  preset.draft.baseURL === "https://api.deepseek.com/v1",
  preset.draft.baseURL,
);
check("预设不覆盖手动改过的名称", preset.draft.name === "我的 DeepSeek");
const keyed = P.reduce(preset, {
  type: "draft/change",
  field: "apiKey",
  value: "sk-demo",
});
const created = P.reduce(keyed, { type: "draft/save" });
check("校验通过才创建配置", created.profiles.length === 1);
check("创建后自动拉取", created.fetch.status === "loading");
check(
  "创建后仍是普通设置页",
  !JSON.stringify(created).includes("setup") &&
    !JSON.stringify(created).includes("setupDone"),
);
check("创建后草稿仍指向已保存配置", created.draft.kind === "edit");
check(
  "保存成功只递增一次反馈令牌",
  created.feedback.id === keyed.feedback.id + 1,
);
check("保存后草稿不再脏", P.select.draftDirty(created) === false);
check("保存后保存栏隐藏", P.select.saveBarVisible(created) === false);

check(
  "没有完成设置的专用动作",
  P.reduce(created, { type: "setup/testAndFinish" }) === created &&
    P.reduce(created, { type: "setup/editProfile" }) === created,
);

const fetched = P.reduce(created, {
  type: "fetch/success",
  requestId: created.inflight.requestId,
  profileId: created.inflight.profileId,
  models: P.REMOTE_MODELS.slice(),
});
check("拉取成功给出模型列表", P.select.remoteModels(fetched).length === 23);
check("拉取成功不带额外错误", fetched.fetch.error === null);

const selected = apply(
  fetched,
  { type: "models/toggle", modelId: "deepseek-v4.1-flash" },
  { type: "models/toggle", modelId: "deepseek-v4-pro" },
);
const added = P.reduce(selected, { type: "models/addSelected" });
check("批量添加两个模型", P.select.addedModels(added).length === 2);
check(
  "首个添加的模型自动成为默认",
  P.select.defaultModel(added).id === "deepseek-v4.1-flash",
);
check("添加后选择归零", added.addView.selected.length === 0);
check("添加后回到已添加视图", added.modelsView === "added");
check(
  "添加模型不改变页面模式",
  !JSON.stringify(added).includes("setup") &&
    !JSON.stringify(added).includes("setupDone") &&
    P.select.addedModels(added).length === 2,
);

const testing = P.reduce(added, { type: "models/testDefault" });
check("测试进行中只置按钮状态", testing.defaultTest.status === "loading");
const testDone = P.reduce(testing, {
  type: "models/testResult",
  modelId: testing.defaultTest.modelId,
  profileId: testing.defaultTest.profileId,
  ok: true,
  message: "默认模型可用",
});
check(
  "测试结果只有一条消息",
  testDone.defaultTest.status === "ok" &&
    testDone.defaultTest.message === "默认模型可用",
);

/* --- 未知 fixture 不会恢复任何特殊工作区 --- */
const legacy = P.createInitialState("legacy");
check(
  "未知状态名没有恢复引导标记",
  !JSON.stringify(legacy).includes("setup") &&
    !JSON.stringify(legacy).includes("setupDone"),
);
check("未知状态名直接给出已有配置", legacy.profiles.length === 2);

/* --- 日常页：草稿、拉取、未保存保护 --- */
const base = P.createInitialState("configured");
check(
  "已有配置只有普通设置页",
  !JSON.stringify(base).includes("setup") &&
    !JSON.stringify(base).includes("setupDone"),
);
check("老配置视为已验证", P.select.profileVerified(base) === true);
const editedConnection = P.reduce(
  P.reduce(base, {
    type: "draft/change",
    field: "baseURL",
    value: "https://api.deepseek.com/v2",
  }),
  { type: "draft/save" },
);
check(
  "改地址后只标未验证，不改变页面模式",
  P.select.profileVerified(editedConnection) === false &&
    !JSON.stringify(editedConnection).includes("setup"),
);
const reverified = P.reduce(
  P.reduce(editedConnection, { type: "models/testDefault" }),
  {
    type: "models/testResult",
    modelId: "deepseek-v4.1-flash",
    profileId: "p1",
    ok: true,
    message: "默认模型可用",
  },
);
check(
  "日常测试通过后恢复已验证",
  P.select.profileVerified(reverified) === true,
);
check(
  "已有密钥不进草稿",
  base.draft.apiKey === "" && base.draft.apiKeyEditing === false,
);
const dirty = P.reduce(base, {
  type: "draft/change",
  field: "baseURL",
  value: "https://api.deepseek.com.cn/v2",
});
check("改地址后有未保存更改", P.select.draftDirty(dirty) === true);
check("改地址后出现使用已保存配置提示", P.select.showDirtyHint(dirty) === true);
check(
  "手改地址后预设变自定义",
  dirty.draft.presetId === "custom",
  dirty.draft.presetId,
);
const fetchStart = P.reduce(dirty, { type: "fetch/start" });
check(
  "拉取记录配置身份",
  fetchStart.inflight.profileId === "p1" &&
    fetchStart.inflight.baseURL === "https://api.deepseek.com/v1",
);
check(
  "拉取时草稿里的新地址保持不动",
  fetchStart.draft.baseURL === "https://api.deepseek.com.cn/v2",
);
const failing = {
  ...fetchStart,
  demo: { ...fetchStart.demo, failNextRequest: true },
};
const failed = P.reduce(failing, {
  type: "fetch/failure",
  requestId: fetchStart.inflight.requestId,
  profileId: fetchStart.inflight.profileId,
  message: "无法连接 https://api.deepseek.com/v1",
});
check("拉取失败保留配置", failed.profiles.length === 2);
check("拉取失败保留已添加模型", P.select.addedModels(failed).length === 2);
check("拉取失败记录单条错误", failed.fetch.status === "error");
check("失败后演示开关复位", failed.demo.failNextRequest === false);
const retried = P.reduce(failed, { type: "fetch/start" });
const retriedOk = P.reduce(retried, {
  type: "fetch/success",
  requestId: retried.inflight.requestId,
  profileId: retried.inflight.profileId,
  models: P.REMOTE_MODELS.slice(),
});
check(
  "重试成功后错误清除",
  retriedOk.fetch.status === "ok" && retriedOk.fetch.error === null,
);
check(
  "重复的旧结果被忽略",
  P.reduce(retriedOk, {
    type: "fetch/success",
    requestId: retriedOk.requestSeq + 99,
    profileId: "p1",
    models: [],
  }) === retriedOk,
);
const cleared = P.reduce(failed, {
  type: "draft/change",
  field: "apiKey",
  value: "sk-demo-kimi",
});
check(
  "相关输入变化时清除拉取错误",
  cleared.fetch.status === "ok" && cleared.fetch.error === null,
);

/* --- Q22：后台请求绑定配置身份 + 保存版本 --- */
const background = P.reduce(base, { type: "fetch/start" });
const switched = P.reduce(background, {
  type: "profile/select",
  profileId: "p2",
});
check(
  "切换配置后不显示上一个配置的拉取中",
  switched.fetch.status === "ok",
  switched.fetch.status,
);
const backgroundDone = P.reduce(switched, {
  type: "fetch/success",
  requestId: background.inflight.requestId,
  profileId: "p1",
  models: P.REMOTE_MODELS.slice(0, 5),
});
check("后台结果只写回原配置", backgroundDone.remoteByProfile.p1.length === 5);
check(
  "后台结果不串到当前配置",
  P.select.remoteModels(backgroundDone).length === 23,
);
const inFlight = P.reduce(base, { type: "fetch/start" });
const resaved = P.reduce(
  P.reduce(inFlight, {
    type: "draft/change",
    field: "baseURL",
    value: "https://api.deepseek.com/v2",
  }),
  { type: "draft/save" },
);
check(
  "保存新地址会发起新请求",
  resaved.requestSeq === inFlight.requestSeq + 1 &&
    resaved.fetch.status === "loading",
);
check(
  "旧请求结果不能覆盖后续保存",
  P.reduce(resaved, {
    type: "fetch/success",
    requestId: inFlight.inflight.requestId,
    profileId: "p1",
    models: [],
  }) === resaved,
);
const resavedTwice = P.reduce(
  P.reduce(resaved, {
    type: "draft/change",
    field: "baseURL",
    value: "https://api.deepseek.com/v3",
  }),
  { type: "draft/save" },
);
check(
  "拉取中连续保存只认最后一次请求",
  resavedTwice.requestSeq === inFlight.requestSeq + 2 &&
    resavedTwice.fetch.status === "loading" &&
    P.select.activeProfile(resavedTwice).baseURL ===
      "https://api.deepseek.com/v3",
);
check(
  "中间那次请求的结果被丢弃",
  P.reduce(resavedTwice, {
    type: "fetch/success",
    requestId: resaved.inflight.requestId,
    profileId: "p1",
    models: [],
  }) === resavedTwice,
);
const tampered = {
  ...inFlight,
  profiles: inFlight.profiles.map((p) =>
    p.id === "p1" ? { ...p, baseURL: "https://other.test/v1" } : p,
  ),
};
const discarded = P.reduce(tampered, {
  type: "fetch/success",
  requestId: tampered.inflight.requestId,
  profileId: "p1",
  models: [],
});
check(
  "请求期间配置变了就丢弃结果",
  P.select.remoteModels(discarded).length === 23 && discarded.inflight === null,
);

/* --- 只保存名称/高级参数不触发拉取 --- */
const renamed = P.reduce(base, {
  type: "draft/change",
  field: "name",
  value: "DeepSeek 主用",
});
const nameSaved = P.reduce(renamed, { type: "draft/save" });
check(
  "只改名称保存不触发拉取",
  nameSaved.requestSeq === base.requestSeq && nameSaved.fetch.status === "ok",
);
check("只改名称保存写入名称", nameSaved.profiles[0].name === "DeepSeek 主用");
const urlSaved = P.reduce(
  P.reduce(base, {
    type: "draft/change",
    field: "baseURL",
    value: "https://api.deepseek.com/v2",
  }),
  { type: "draft/save" },
);
check(
  "改地址保存后自动拉取",
  urlSaved.requestSeq === base.requestSeq + 1 &&
    urlSaved.fetch.status === "loading",
);

/* --- Q18/19：密钥掩码与更换 --- */
const keyEdit = P.reduce(base, { type: "draft/keyEditing", value: true });
check(
  "更换密钥才出现空输入",
  keyEdit.draft.apiKeyEditing === true && keyEdit.draft.apiKey === "",
);
check("只打开更换密钥不算修改", P.select.draftDirty(keyEdit) === false);
const emptyKey = P.reduce(keyEdit, { type: "draft/save" });
check("打开更换密钥但留空被拦下", !!emptyKey.draft.errors.apiKey);
const keyTyped = P.reduce(keyEdit, {
  type: "draft/change",
  field: "apiKey",
  value: "sk-new",
});
check("填了新密钥才算修改", P.select.draftDirty(keyTyped) === true);
const keySaved = P.reduce(keyTyped, { type: "draft/save" });
check("保存新密钥写入配置", keySaved.profiles[0].apiKey === "sk-new");
check(
  "保存后回到掩码状态",
  keySaved.draft.apiKeyEditing === false && keySaved.draft.apiKey === "",
);
check("换密钥保存触发拉取", keySaved.requestSeq === base.requestSeq + 1);
const cancelKey = P.reduce(keyEdit, {
  type: "draft/keyEditing",
  value: false,
});
check(
  "取消更换保留已保存密钥",
  cancelKey.profiles[0].apiKey === base.profiles[0].apiKey &&
    cancelKey.draft.apiKeyEditing === false,
);

/* --- 预设与真实 URL 同时可见 --- */
const presetPick = P.reduce(
  P.reduce(base, { type: "draft/change", field: "name", value: "手改的名字" }),
  { type: "draft/preset", presetId: "glm" },
);
check(
  "选预设填地址",
  presetPick.draft.baseURL === "https://open.bigmodel.cn/api/paas/v4",
);
check("选预设不覆盖已改名称", presetPick.draft.name === "手改的名字");

/* --- 供应商公共 JSON 与模型生成参数 --- */
check(
  "供应商侧不再持有生成参数",
  !Object.prototype.hasOwnProperty.call(base.profiles[0], "advanced") &&
    base.draft.advanced.extraJSON === "" &&
    !!base.profiles[0].legacyAdvanced,
  JSON.stringify(Object.keys(base.profiles[0])),
);
const badJson = P.reduce(
  P.reduce(base, {
    type: "draft/change",
    field: "extraJSON",
    value: "{oops",
  }),
  { type: "draft/save" },
);
check(
  "非法额外 JSON 被拦下",
  !!badJson.draft.errors.extraJSON && badJson.profiles[0].extraJSON === "",
  badJson.draft.errors.extraJSON,
);
const reservedJson = P.reduce(
  P.reduce(base, {
    type: "draft/change",
    field: "extraJSON",
    value: '{"temperature":0.7}',
  }),
  { type: "draft/save" },
);
check(
  "公共 JSON reserved key 指向模型高级参数",
  !!reservedJson.draft.errors.extraJSON &&
    reservedJson.draft.errors.extraJSON.includes(
      "请到具体模型的高级生成参数中设置",
    ) &&
    reservedJson.profiles[0].extraJSON === "",
  reservedJson.draft.errors.extraJSON,
);
const goodJson = P.reduce(
  P.reduce(base, {
    type: "draft/change",
    field: "extraJSON",
    value: '{"enable_thinking": false}',
  }),
  { type: "draft/save" },
);
check(
  "合法额外 JSON 保存进供应商配置",
  goodJson.profiles[0].extraJSON === '{"enable_thinking": false}',
);
check("保存公共 JSON 不触发拉取", goodJson.requestSeq === base.requestSeq);

const migratedA = P.select.effectiveRequestBody(
  base,
  "p1",
  "deepseek-v4.1-flash",
);
const migratedB = P.select.effectiveRequestBody(base, "p1", "deepseek-v4-pro");
check(
  "旧 fixture 的值复制到当时每个模型",
  migratedA.temperature === 0.2 &&
    migratedA.max_tokens === 4096 &&
    migratedA.top_p === 1 &&
    migratedB.temperature === 0.2 &&
    migratedB.max_tokens === 4096 &&
    migratedB.top_p === 1,
  `${JSON.stringify(migratedA)} / ${JSON.stringify(migratedB)}`,
);
check(
  "legacy 字段与 generationParams 分开",
  base.profiles[0].legacyAdvanced.temperature === "0.2" &&
    base.profiles[0].models[0].generationParams.temperature.enabled === true &&
    !base.profiles[0].models[0].legacyAdvanced,
);
const newFromFixture = apply(
  base,
  { type: "models/view", view: "add" },
  { type: "models/toggle", modelId: "deepseek-chat" },
  { type: "models/addSelected" },
);
const newBody = P.select.effectiveRequestBody(
  newFromFixture,
  "p1",
  "deepseek-chat",
);
check(
  "新模型三项默认不发送",
  !["temperature", "max_tokens", "top_p"].some((key) =>
    Object.prototype.hasOwnProperty.call(newBody, key),
  ),
  JSON.stringify(newBody),
);
check(
  "新模型不受旧 fixture 影响",
  Object.values(
    newFromFixture.profiles[0].models.find((m) => m.id === "deepseek-chat")
      .generationParams,
  ).every((item) => !item.enabled),
);
const detailBase = P.reduce(base, {
  type: "models/openDetail",
  modelId: "deepseek-v4.1-flash",
});
const detailInvalid = P.reduce(
  P.reduce(detailBase, {
    type: "detail/genValue",
    key: "temperature",
    value: "abc",
  }),
  { type: "detail/save" },
);
check(
  "模型详情非数字行内报错",
  !!detailInvalid.detail.errors["gen.temperature"] && !!detailInvalid.detail,
  JSON.stringify(detailInvalid.detail.errors),
);
const savedGen = P.reduce(
  P.reduce(detailBase, {
    type: "detail/genValue",
    key: "temperature",
    value: "0.4",
  }),
  { type: "detail/save" },
);
const changedA = P.select.effectiveRequestBody(
  savedGen,
  "p1",
  "deepseek-v4.1-flash",
);
const unchangedB = P.select.effectiveRequestBody(
  savedGen,
  "p1",
  "deepseek-v4-pro",
);
check(
  "保存模型 A 不改模型 B",
  changedA.temperature === 0.4 &&
    unchangedB.temperature === 0.2 &&
    changedA.max_tokens === unchangedB.max_tokens,
  `${JSON.stringify(changedA)} / ${JSON.stringify(unchangedB)}`,
);
check(
  "A/B effective body 可不同",
  JSON.stringify(changedA) !== JSON.stringify(unchangedB),
);
check(
  "保存模型不回传供应商且不拉取",
  savedGen.profiles[0].name === base.profiles[0].name &&
    savedGen.requestSeq === base.requestSeq &&
    savedGen.networkLog.length === base.networkLog.length,
);

/* --- 未保存保护 --- */
const guarded = P.reduce(dirty, { type: "profile/select", profileId: "p2" });
check(
  "脏草稿切换配置先弹确认",
  !!guarded.dialog &&
    guarded.dialog.kind === "unsaved" &&
    guarded.activeProfileId === "p1",
);
check(
  "弹层打开时其他动作被挡住",
  P.reduce(guarded, {
    type: "draft/change",
    field: "name",
    value: "x",
  }) === guarded,
);
const cancelled = P.reduce(guarded, {
  type: "dialog/resolve",
  choice: "cancel",
});
check(
  "取消后留在原配置且草稿还在",
  cancelled.activeProfileId === "p1" &&
    cancelled.dialog === null &&
    cancelled.draft.baseURL === "https://api.deepseek.com.cn/v2",
);
const discardedSwitch = P.reduce(guarded, {
  type: "dialog/resolve",
  choice: "discard",
});
check(
  "放弃修改后切到新配置",
  discardedSwitch.activeProfileId === "p2" &&
    discardedSwitch.draft.baseURL === "https://api.moonshot.cn/v1",
);
check(
  "放弃修改不动原配置",
  discardedSwitch.profiles[0].baseURL === "https://api.deepseek.com/v1",
);
const namedForGuard = P.reduce(base, {
  type: "draft/change",
  field: "name",
  value: "DeepSeek 临时",
});
const savedAndSwitched = P.reduce(
  P.reduce(namedForGuard, { type: "profile/select", profileId: "p2" }),
  { type: "dialog/resolve", choice: "save" },
);
check(
  "保存并继续先保存再切换",
  savedAndSwitched.activeProfileId === "p2" &&
    savedAndSwitched.profiles[0].name === "DeepSeek 临时",
);

/* --- 新建工作区与供应商→模型同步 --- */
const syncBase = P.createInitialState("configured");
const syncSelected = P.reduce(
  P.reduce(syncBase, { type: "models/view", view: "add" }),
  { type: "models/toggle", modelId: "kimi-k2.5" },
);
const syncTested = P.reduce(syncSelected, { type: "models/testDefault" });
const syncTestDone = P.reduce(syncTested, {
  type: "models/testResult",
  modelId: syncTested.defaultTest.modelId,
  profileId: syncTested.defaultTest.profileId,
  ok: true,
  message: "默认模型可用",
});
const syncCreating = P.reduce(syncTestDone, { type: "profile/startCreate" });
check(
  "点新增立即切到未保存的新工作区",
  syncCreating.activeProfileId === P.NEW_PROFILE_ID &&
    syncCreating.createOrigin.profileId === "p1" &&
    syncCreating.draft.kind === "new" &&
    syncCreating.modelsView === "added",
  `${syncCreating.activeProfileId} / ${syncCreating.createOrigin?.profileId}`,
);
check(
  "新工作区下方模型与选择反馈清空",
  P.select.addedModels(syncCreating).length === 0 &&
    P.select.remoteModels(syncCreating).length === 0 &&
    P.select.defaultModel(syncCreating) === null &&
    syncCreating.addView.selected.length === 0 &&
    syncCreating.removal === null &&
    syncCreating.defaultTest.status === "idle" &&
    syncCreating.fetch.status === "idle",
);
check(
  "新建工作区不持久化空实体",
  syncCreating.profiles.length === 2 &&
    JSON.stringify(syncCreating.profiles) === JSON.stringify(syncBase.profiles),
);
check(
  "新工作区拉取需要保存后才可用",
  P.reduce(syncCreating, { type: "fetch/start" }) === syncCreating,
);

const syncInflightA = P.reduce(syncBase, { type: "fetch/start" });
const syncCreateDuringFetch = P.reduce(syncInflightA, {
  type: "profile/startCreate",
});
const syncOldSuccess = P.reduce(syncCreateDuringFetch, {
  type: "fetch/success",
  requestId: syncInflightA.inflight.requestId,
  profileId: "p1",
  models: P.REMOTE_MODELS.slice(0, 5),
});
check(
  "A旧拉取结果只写A缓存不写新工作区",
  syncOldSuccess.remoteByProfile.p1.length === 5 &&
    P.select.remoteModels(syncOldSuccess).length === 0 &&
    syncOldSuccess.fetch.status === "idle" &&
    syncOldSuccess.activeProfileId === P.NEW_PROFILE_ID,
);
const syncOldFailure = P.reduce(syncCreateDuringFetch, {
  type: "fetch/failure",
  requestId: syncInflightA.inflight.requestId,
  profileId: "p1",
  message: "旧失败",
});
check(
  "A旧拉取失败不污染新工作区",
  syncOldFailure.fetch.status === "idle" &&
    syncOldFailure.activeProfileId === P.NEW_PROFILE_ID &&
    syncOldFailure.fetch.error === null,
);

const syncCanceled = P.reduce(syncCreating, { type: "draft/cancel" });
check(
  "取消新建恢复进入前的供应商与模型",
  syncCanceled.activeProfileId === "p1" &&
    syncCanceled.createOrigin === null &&
    syncCanceled.draft.kind === "edit" &&
    P.select.addedModels(syncCanceled).length === 2 &&
    P.select.defaultModel(syncCanceled).id === "deepseek-v4.1-flash",
);
check(
  "取消新建恢复模型区UI状态且不删已保存数据",
  syncCanceled.addView.selected.length === 1 &&
    syncCanceled.defaultTest.status === "ok" &&
    syncCanceled.fetch.status === "ok" &&
    JSON.stringify(syncCanceled.profiles) === JSON.stringify(syncBase.profiles),
);

const syncDirtyCreate = P.reduce(syncCreating, {
  type: "draft/change",
  field: "name",
  value: "备用供应商 B",
});
const syncGuard = P.reduce(syncDirtyCreate, {
  type: "profile/select",
  profileId: "p2",
});
check(
  "新建草稿选择旧供应商先弹未保存守卫",
  !!syncGuard.dialog &&
    syncGuard.dialog.kind === "unsaved" &&
    syncGuard.activeProfileId === P.NEW_PROFILE_ID,
);
const syncGuardDiscard = P.reduce(syncGuard, {
  type: "dialog/resolve",
  choice: "discard",
});
check(
  "放弃新建草稿后切到所选旧供应商",
  syncGuardDiscard.activeProfileId === "p2" &&
    P.select.addedModels(syncGuardDiscard).length === 1 &&
    syncGuardDiscard.draft.baseURL === "https://api.moonshot.cn/v1",
);

const readyB = apply(
  syncCreating,
  { type: "draft/change", field: "name", value: "备用供应商 B" },
  { type: "draft/preset", presetId: "kimi" },
  { type: "draft/change", field: "apiKey", value: "sk-b" },
);
const savedB = P.reduce(readyB, { type: "draft/save" });
check(
  "保存新配置后它成为当前身份并自动拉取",
  savedB.activeProfileId === "p3" &&
    savedB.profiles.length === 3 &&
    savedB.createOrigin === null &&
    savedB.fetch.status === "loading" &&
    savedB.inflight.profileId === "p3" &&
    savedB.modelsView === "add" &&
    P.select.addedModels(savedB).length === 0,
);
const savedBWhileAInflight = apply(
  syncCreateDuringFetch,
  { type: "draft/change", field: "name", value: "备用供应商 B" },
  { type: "draft/preset", presetId: "kimi" },
  { type: "draft/change", field: "apiKey", value: "sk-b" },
  { type: "draft/save" },
);
check(
  "保存新配置后A旧响应按requestId丢弃",
  P.reduce(savedBWhileAInflight, {
    type: "fetch/success",
    requestId: syncInflightA.inflight.requestId,
    profileId: "p1",
    models: [],
  }) === savedBWhileAInflight,
);
const fetchedB = P.reduce(savedB, {
  type: "fetch/success",
  requestId: savedB.inflight.requestId,
  profileId: "p3",
  models: P.REMOTE_MODELS.slice(),
});
check(
  "新配置只写自己的模型缓存",
  fetchedB.remoteByProfile.p3.length === P.REMOTE_MODELS.length &&
    fetchedB.remoteByProfile.p1.length === P.REMOTE_MODELS.length &&
    P.select.addedModels(fetchedB).length === 0,
);
const addedB = P.reduce(
  P.reduce(fetchedB, { type: "models/toggle", modelId: "glm-4.6" }),
  { type: "models/addSelected" },
);
check(
  "新配置首个添加模型成为默认且可测试",
  P.select.addedModels(addedB).length === 1 &&
    P.select.defaultModel(addedB).id === "glm-4.6",
);
const testingB = P.reduce(addedB, { type: "models/testDefault" });
check(
  "测试目标属于新配置",
  testingB.defaultTest.profileId === "p3" &&
    testingB.defaultTest.modelId === "glm-4.6",
);

const scopedLists = {
  ...addedB,
  remoteByProfile: {
    ...addedB.remoteByProfile,
    p1: P.REMOTE_MODELS.slice(0, 5),
    p2: P.REMOTE_MODELS.slice(0, 2),
  },
};
const listA = P.reduce(scopedLists, {
  type: "profile/select",
  profileId: "p1",
});
const listB = P.reduce(listA, { type: "profile/select", profileId: "p2" });
const listBBack = P.reduce(listB, { type: "profile/select", profileId: "p3" });
check(
  "顶部切换后拉取列表、选择集合和测试目标随当前供应商",
  P.select.remoteModels(listA).length === 5 &&
    P.select.remoteModels(listB).length === 2 &&
    P.select.remoteModels(listBBack).length === P.REMOTE_MODELS.length &&
    listA.addView.selected.length === 0 &&
    listB.addView.selected.length === 0 &&
    listA.defaultTest.status === "idle" &&
    listB.defaultTest.status === "idle",
);
check(
  "顶部切换后基本资料与公共参数随当前供应商",
  listA.draft.name === "DeepSeek 官方" &&
    listA.draft.advanced.extraJSON === "" &&
    listB.draft.name === "Kimi 官方" &&
    listB.draft.advanced.extraJSON === "" &&
    listBBack.draft.name === "备用供应商 B",
);
check(
  "模型生成参数不随供应商切换漂移",
  P.select.effectiveRequestBody(listA, "p1", "deepseek-v4-pro").temperature ===
    0.2 &&
    P.select.effectiveRequestBody(listB, "p2", "kimi-k2.5").temperature ===
      0.3 &&
    P.select.effectiveRequestBody(listB, "p2", "kimi-k2.5").max_tokens ===
      undefined,
);
check(
  "A/B 多次切换后模型仍各自一致",
  P.select.addedModels(listA).length === 2 &&
    P.select.defaultModel(listA).id === "deepseek-v4.1-flash" &&
    P.select.addedModels(listBBack).length === 1 &&
    P.select.defaultModel(listBBack).id === "glm-4.6",
);

/* --- 移除与撤销 --- */
const removed = P.reduce(base, {
  type: "models/remove",
  modelId: "deepseek-v4.1-flash",
});
check(
  "移除默认模型后默认落到下一个",
  P.select.addedModels(removed).length === 1 &&
    removed.profiles[0].defaultModelId === "deepseek-v4-pro",
);
check(
  "移除后留下可撤销的记录",
  !!removed.removal && removed.removal.wasDefault === true,
);
const undone = P.reduce(removed, { type: "models/undoRemove" });
check(
  "撤销恢复模型与默认",
  P.select.addedModels(undone).length === 2 &&
    undone.profiles[0].defaultModelId === "deepseek-v4.1-flash" &&
    undone.removal === null,
);
const defaultSet = P.reduce(base, {
  type: "models/setDefault",
  modelId: "deepseek-v4-pro",
});
check(
  "设默认立即生效",
  defaultSet.profiles[0].defaultModelId === "deepseek-v4-pro",
);

/* --- 删除配置（Q24 按后果区分文案，属于渲染层，见点击驱动） --- */
const deleteAsk = P.reduce(base, { type: "profile/deleteRequest" });
check(
  "删除配置先二次确认",
  !!deleteAsk.dialog && deleteAsk.dialog.kind === "deleteProfile",
);
check(
  "取消删除保留配置",
  P.reduce(deleteAsk, { type: "dialog/resolve", choice: "cancel" }).profiles
    .length === 2,
);
const deleted = P.reduce(deleteAsk, {
  type: "dialog/resolve",
  choice: "confirm",
});
check(
  "确认删除后回退到另一个配置",
  deleted.profiles.length === 1 && deleted.activeProfileId === "p2",
);
const afterFirstDelete = P.reduce(
  P.reduce(base, { type: "profile/deleteRequest" }),
  { type: "dialog/resolve", choice: "confirm" },
);
const afterSecondDelete = P.reduce(
  P.reduce(afterFirstDelete, { type: "profile/deleteRequest" }),
  { type: "dialog/resolve", choice: "confirm" },
);
check(
  "删掉最后一个配置回到普通新建表单",
  afterSecondDelete.profiles.length === 0 &&
    afterSecondDelete.draft.kind === "new" &&
    P.select.saveBarVisible(afterSecondDelete) === true &&
    !JSON.stringify(afterSecondDelete).includes("setup"),
);

/* --- 模型详情（Q25：接口模型名不可改） --- */
const detailOpen = P.reduce(base, {
  type: "models/openDetail",
  modelId: "deepseek-v4.1-flash",
});
check(
  "点模型进入详情子视图",
  !!detailOpen.detail &&
    detailOpen.detail.form.modelId === "deepseek-v4.1-flash",
);
const detailEdited = P.reduce(detailOpen, {
  type: "detail/change",
  field: "displayName",
  value: "主力",
});
check("详情改动算未保存", P.select.detailDirty(detailEdited) === true);
check(
  "详情改动不影响配置保存栏",
  P.select.draftDirty(detailEdited) === false &&
    P.select.saveBarVisible(detailEdited) === false,
);
const detailGuard = P.reduce(detailEdited, { type: "detail/close" });
check(
  "退出详情前弹未保存确认",
  !!detailGuard.dialog && detailGuard.dialog.intent.type === "closeDetail",
);
const detailDiscarded = P.reduce(detailGuard, {
  type: "dialog/resolve",
  choice: "discard",
});
check(
  "放弃详情修改回到列表",
  detailDiscarded.detail === null &&
    detailDiscarded.profiles[0].models[0].displayName === "DeepSeek V4.1 Flash",
);
const detailSaved = P.reduce(detailEdited, { type: "detail/save" });
check(
  "保存模型才写入显示名",
  detailSaved.detail === null &&
    detailSaved.profiles[0].models[0].displayName === "主力",
);
const idTampered = P.reduce(
  P.reduce(detailOpen, {
    type: "detail/change",
    field: "modelId",
    value: "hacked-model",
  }),
  { type: "detail/save" },
);
check(
  "接口模型名不会被改掉",
  idTampered.profiles[0].models[0].modelId === "deepseek-v4.1-flash",
  idTampered.profiles[0].models[0].modelId,
);

/* --- Q30 单编辑器：详情期间只能有一份草稿 --- */
const dirtyDraft = P.reduce(base, {
  type: "draft/change",
  field: "baseURL",
  value: "https://api.deepseek.com.cn/v2",
});
const editWithDirty = P.reduce(dirtyDraft, {
  type: "models/openDetail",
  modelId: "deepseek-v4.1-flash",
});
check(
  "配置有未保存改动时点编辑先确认",
  !!editWithDirty.dialog &&
    editWithDirty.dialog.kind === "unsaved" &&
    editWithDirty.dialog.intent.type === "openDetail",
  JSON.stringify(editWithDirty.dialog),
);
check("确认前不进入模型详情", editWithDirty.detail === null);
const editCanceled = P.reduce(editWithDirty, {
  type: "dialog/resolve",
  choice: "cancel",
});
check(
  "取消后留在原状",
  editCanceled.detail === null &&
    editCanceled.draft.baseURL === "https://api.deepseek.com.cn/v2" &&
    P.select.draftDirty(editCanceled) === true,
  `${editCanceled.detail} / ${editCanceled.draft.baseURL}`,
);
const editDiscarded = P.reduce(editWithDirty, {
  type: "dialog/resolve",
  choice: "discard",
});
check(
  "放弃修改只放弃配置草稿后进详情",
  !!editDiscarded.detail &&
    editDiscarded.draft.baseURL === "https://api.deepseek.com/v1" &&
    P.select.draftDirty(editDiscarded) === false,
  `${!!editDiscarded.detail} / ${editDiscarded.draft.baseURL}`,
);
check(
  "详情打开时配置保存栏不出现",
  P.select.saveBarVisible(editDiscarded) === false &&
    P.select.detailDirty(editDiscarded) === false,
);
const editSaved = P.reduce(editWithDirty, {
  type: "dialog/resolve",
  choice: "save",
});
check(
  "保存并继续先存配置再进详情",
  !!editSaved.detail &&
    editSaved.profiles[0].baseURL === "https://api.deepseek.com.cn/v2" &&
    P.select.draftDirty(editSaved) === false,
  `${!!editSaved.detail} / ${editSaved.profiles[0].baseURL}`,
);
check(
  "保存并继续后没有第二条保存栏",
  P.select.saveBarVisible(editSaved) === false &&
    P.select.detailDirty(editSaved) === false,
);
const invalidDraft = P.reduce(base, {
  type: "draft/change",
  field: "baseURL",
  value: "not-a-url",
});
const invalidOpen = P.reduce(invalidDraft, {
  type: "models/openDetail",
  modelId: "deepseek-v4.1-flash",
});
const invalidSaved = P.reduce(invalidOpen, {
  type: "dialog/resolve",
  choice: "save",
});
check(
  "保存被校验拦下时不进详情",
  invalidSaved.detail === null && !!invalidSaved.draft.errors.baseURL,
  JSON.stringify(invalidSaved.draft.errors),
);
const detailEditing = P.reduce(editDiscarded, {
  type: "detail/change",
  field: "displayName",
  value: "主力",
});
const deleteWhileDetailDirty = P.reduce(detailEditing, {
  type: "profile/deleteRequest",
});
check(
  "详情有未保存改动时删除配置先确认",
  !!deleteWhileDetailDirty.dialog &&
    deleteWhileDetailDirty.dialog.kind === "unsaved" &&
    deleteWhileDetailDirty.dialog.intent.type === "deleteRequest",
  JSON.stringify(deleteWhileDetailDirty.dialog),
);
const deleteAfterDetailSaved = P.reduce(deleteWhileDetailDirty, {
  type: "dialog/resolve",
  choice: "save",
});
check(
  "保存模型后才出现删除确认",
  !!deleteAfterDetailSaved.dialog &&
    deleteAfterDetailSaved.dialog.kind === "deleteProfile" &&
    deleteAfterDetailSaved.profiles[0].models[0].displayName === "主力",
  String(deleteAfterDetailSaved.dialog && deleteAfterDetailSaved.dialog.kind),
);
const editAsk = P.reduce(detailEdited, { type: "setup/editProfile" });
check(
  "没有单独的「修改配置」导航",
  editAsk === detailEdited && editAsk.dialog === null,
  JSON.stringify(editAsk.dialog),
);
check(
  "详情未保存时配置草稿仍是同一个",
  !!detailEdited.detail && detailEdited.draft.kind === "edit",
);
check(
  "保存模型后仍在普通设置页",
  detailSaved.detail === null &&
    !JSON.stringify(detailSaved).includes("setup") &&
    detailSaved.profiles[0].models[0].displayName === "主力",
);

/* --- Q26：重新拉取只更新可添加清单 --- */
const renamedModel = P.reduce(
  P.reduce(base, {
    type: "models/openDetail",
    modelId: "deepseek-v4-pro",
  }),
  { type: "detail/change", field: "displayName", value: "我的 Pro" },
);
const savedRenamed = P.reduce(renamedModel, { type: "detail/save" });
const refetchStart = P.reduce(savedRenamed, { type: "fetch/start" });
const refetchDone = P.reduce(refetchStart, {
  type: "fetch/success",
  requestId: refetchStart.inflight.requestId,
  profileId: refetchStart.inflight.profileId,
  models: P.REMOTE_MODELS.filter((m) => m.id === "deepseek-chat"),
});
check(
  "重新拉取只更新可添加清单",
  P.select.remoteModels(refetchDone).length === 1,
  String(P.select.remoteModels(refetchDone).length),
);
check(
  "重新拉取不删除已添加模型",
  P.select.addedModels(refetchDone).length === 2,
  String(P.select.addedModels(refetchDone).length),
);
check(
  "重新拉取不覆盖用户改过的显示名",
  refetchDone.profiles[0].models.find((m) => m.id === "deepseek-v4-pro")
    .displayName === "我的 Pro",
);
check(
  "远程消失的模型仍是默认",
  refetchDone.profiles[0].defaultModelId === "deepseek-v4.1-flash",
);
const testMissing = P.reduce(refetchDone, { type: "models/testDefault" });
check(
  "远程消失的模型仍能发起测试",
  testMissing.defaultTest.status === "loading" &&
    testMissing.defaultTest.modelId === "deepseek-v4.1-flash",
);

/* --- 添加模型清单 --- */
const addViewState = P.reduce(base, { type: "models/view", view: "add" });
check(
  "添加视图默认隐藏已添加",
  P.select.remotePage(addViewState).total === 21,
  String(P.select.remotePage(addViewState).total),
);
const showAddedState = P.reduce(addViewState, {
  type: "models/toggleShowAdded",
  value: true,
});
check(
  "打开显示已添加后总数变化",
  P.select.remotePage(showAddedState).total === 23 &&
    P.select.remotePage(showAddedState).addedCount === 2,
);
const searched = P.reduce(showAddedState, {
  type: "models/search",
  query: "kimi",
});
check(
  "搜索按模型名或接口名过滤",
  P.select.remotePage(searched).total === 2,
  String(P.select.remotePage(searched).total),
);
check("搜索重置回第一页", searched.addView.page === 0);

const expectedUnaddedIds = P.select
  .remoteModels(addViewState)
  .filter(
    (remote) =>
      !P.select.addedModels(addViewState).some((m) => m.id === remote.id),
  )
  .map((remote) => remote.id);
const selectedAll = P.reduce(addViewState, { type: "models/selectAll" });
check(
  "全选一次覆盖远程清单全部未添加模型",
  selectedAll.addView.selected.length === 21 &&
    JSON.stringify(selectedAll.addView.selected.slice().sort()) ===
      JSON.stringify(expectedUnaddedIds.slice().sort()),
  String(selectedAll.addView.selected.length),
);
check(
  "全选跨页且跳过已添加项",
  selectedAll.addView.selected.length > P.PAGE_SIZE &&
    !selectedAll.addView.selected.some((id) =>
      P.select.addedModels(selectedAll).some((m) => m.id === id),
    ),
);
const searchedBeforeAll = P.reduce(addViewState, {
  type: "models/search",
  query: "deepseek-chat",
});
const allWhileNarrowSearch = P.reduce(searchedBeforeAll, {
  type: "models/selectAll",
});
check(
  "窄搜索不缩减全选范围",
  P.select.remotePage(searchedBeforeAll).total === 1 &&
    allWhileNarrowSearch.addView.selected.length === 21,
  `${P.select.remotePage(searchedBeforeAll).total} / ${allWhileNarrowSearch.addView.selected.length}`,
);
const clearedAll = P.reduce(allWhileNarrowSearch, {
  type: "models/clearSelection",
});
check("清空选择归零", clearedAll.addView.selected.length === 0);
const addedAll = P.reduce(selectedAll, { type: "models/addSelected" });
const addedAllIds = P.select.addedModels(addedAll).map((m) => m.id);
check(
  "批量添加跳过已存在项且无截断",
  addedAllIds.length === 23 && new Set(addedAllIds).size === 23,
  `${addedAllIds.length} / ${new Set(addedAllIds).size}`,
);
const switchedFromAll = P.reduce(selectedAll, {
  type: "profile/select",
  profileId: "p2",
});
const p2All = P.reduce(
  P.reduce(switchedFromAll, { type: "models/view", view: "add" }),
  { type: "models/selectAll" },
);
const p1AfterRoundTrip = P.reduce(p2All, {
  type: "profile/select",
  profileId: "p1",
});
check(
  "切换供应商隔离全选且不破坏已保存数据",
  switchedFromAll.addView.selected.length === 0 &&
    p2All.addView.selected.length === 22 &&
    p1AfterRoundTrip.addView.selected.length === 0 &&
    P.select.addedModels(p1AfterRoundTrip).length === 2 &&
    p2All.profiles.find((p) => p.id === "p2").models.length === 1,
  `${p2All.addView.selected.length} / ${p1AfterRoundTrip.addView.selected.length}`,
);

/* ---------- 2. 静态约束 ---------- */

check("没有数据清理入口", !/清空对话|数据清理|清空全部/.test(html));
check("没有泛化的测试连接按钮", !html.includes("测试连接"));
check("没有顶层标签页", !/role="tablist"/.test(html));
check(
  "没有手动新增模型的入口",
  !/models\/addManual|models\/createModel/.test(html),
);
check(
  "全选只有唯一文案且没有范围变体",
  (html.match(/data-action="models\/selectAll">全选<\/button>/g) || [])
    .length === 1 &&
    !html.includes("全选本页") &&
    !html.includes("全选当前结果") &&
    !html.includes("全选搜索结果") &&
    !html.includes("models/selectPage") &&
    !html.includes("selectAllFiltered"),
);
check(
  "供应商高级区只留公共 JSON",
  /advancedOpen: false/.test(html) &&
    !html.includes('id="advancedSub"') &&
    !html.includes('data-field="temperature"') &&
    !html.includes('data-field="maxTokens"') &&
    !html.includes('data-field="topP"'),
);
check("发送开关改归模型详情", html.includes("data-gen-send="));
check("额外请求 JSON 存在", html.includes('id="paramExtraJSON"'));
check("模型详情高级生成参数存在", html.includes('id="detailGenerationParams"'));
check("legacy fixture 有独立说明", html.includes('id="legacyMigrationNote"'));
check(
  "已保存配置提示文案存在",
  html.includes("使用已保存配置；当前有未保存更改"),
);
check(
  "模型区不再写当前供应商配置归属说明",
  !html.split('<script id="state-module">')[0].includes("当前供应商配置："),
);
check("已添加默认隐藏", /showAdded: false/.test(moduleCode));
check(
  "新模型三项默认不发送",
  /enabled: false, value: "0\.2"/.test(moduleCode) &&
    /enabled: false, value: "4096"/.test(moduleCode) &&
    /enabled: false, value: "1"/.test(moduleCode),
);
check(
  "供应商侧没有 advanced 请求来源",
  !/profile\.advanced\./.test(moduleCode) &&
    /profile\.extraJSON/.test(moduleCode),
);
check("无外部依赖脚本", !/<script[^>]+src=/.test(html));
check("无外部样式表", !/<link[^>]+stylesheet/.test(html));
check("无网络调用", !/\bfetch\(|XMLHttpRequest|WebSocket/.test(html));
check("focus 可见样式存在", html.includes(":focus-visible"));
check(
  "弹层有宽度上限",
  html.includes("max-width: min(430px, calc(100vw - 32px))"),
);
check("页大小常量为 8", P.PAGE_SIZE === 8, String(P.PAGE_SIZE));
check(
  "添加视图不做推荐排序",
  !/推荐|sort\(/.test(html),
  "出现了推荐或排序逻辑",
);
check("密钥掩码样式存在", html.includes(".key-mask"));
check(
  "首次与日常共用同一个配置编辑器（高级参数始终存在）",
  !html.includes("showAdvanced: false") && html.includes("showAdvanced: true"),
);
check("没有步骤药丸样式", !/\.step-badge\s*\{/.test(html));
check(
  "没有「修改配置」导航动作",
  !/case "setup\/editProfile"/.test(html) &&
    !/setup\/editProfile"[^,]*>修改配置/.test(html),
);
const uiMarkup = html.split('<script id="state-module">')[0];
check(
  "首屏文案没有旧领域术语",
  !uiMarkup.includes("模型配置") &&
    !uiMarkup.includes("服务商") &&
    uiMarkup.includes("供应商配置"),
);
check(
  "只有一条被选中的视觉骨架",
  !uiMarkup.includes("visual-switcher") &&
    !uiMarkup.includes("data-visual-set") &&
    !uiMarkup.includes('[data-visual="b"]') &&
    !uiMarkup.includes('[data-visual="c"]'),
);
check(
  "没有引导专用动作",
  !/case "setup\//.test(moduleCode) &&
    !/data-action="setup\//.test(html) &&
    !html.includes("setupDone") &&
    !html.includes("setupTest"),
);
check("没有「完成」按钮", !/>完成</.test(html));
check(
  "测试按钮附近没有费用或长度免责声明",
  !/可能产生少量费用|极短的测试请求|会产生费用|按 token 计费/.test(html),
);

/* ---------- 3. Edge headless 渲染、测量与点击驱动 ---------- */

const edgeCandidates = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
];
const edge = edgeCandidates.find((candidate) => existsSync(candidate)) ?? null;

const browserRuns = {};
let measure = null;
const drives = {};

function unescapeHtml(text) {
  return text
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function extractPre(dom, id) {
  const match = dom.match(
    new RegExp(`<pre id="${id}"[^>]*>([\\s\\S]*?)</pre>`),
  );
  if (!match) return null;
  try {
    return JSON.parse(unescapeHtml(match[1]));
  } catch {
    return null;
  }
}

function runEdge(query, label) {
  const profileDir = mkdtempSync(join(tmpdir(), "zah-prefs-interaction-"));
  try {
    const url = `${pathToFileURL(prototypePath).href}?${query}`;
    const result = spawnSync(
      edge,
      [
        "--headless=new",
        "--disable-gpu",
        "--no-sandbox",
        "--virtual-time-budget=8000",
        `--user-data-dir=${profileDir}`,
        "--window-size=1100,1600",
        "--dump-dom",
        url,
      ],
      {
        encoding: "utf8",
        maxBuffer: 48 * 1024 * 1024,
        windowsHide: true,
        timeout: 120000,
      },
    );
    browserRuns[label] = {
      status: result.status,
      stderr: (result.stderr || "").slice(0, 400),
    };
    if (result.error || result.status !== 0) {
      failures.push(
        `${label}：Edge 运行失败 ${result.error?.message ?? result.stderr}`,
      );
      return "";
    }
    return result.stdout;
  } finally {
    try {
      rmSync(profileDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      /* Edge 子进程偶尔还持有临时 profile，留给系统清理 */
    }
  }
}

if (!edge) {
  check(
    "Edge 可用",
    false,
    `找不到 Microsoft Edge，已尝试：${edgeCandidates.join("、")}`,
  );
} else {
  check("Edge 可用", true, edge);

  const measureDom = runEdge("measure=1&state=dirty", "measure");
  measure = extractPre(measureDom, "prototype-measure");
  check("测量结果可读", !!measure, "未找到 #prototype-measure JSON");
  if (measure) {
    check(
      "覆盖主要视图状态",
      new Set(measure.panes.map((p) => p.label)).size === 3 &&
        measure.dialogs.length === 3,
      JSON.stringify(measure.panes.map((p) => p.label)),
    );
    for (const width of measure.panes) {
      check(
        `${width.label} @${width.width}px 无横向溢出`,
        width.overflowing.length === 0,
        width.overflowing.join(", "),
      );
      check(
        `${width.label} @${width.width}px 内容不超容器`,
        width.paneScrollWidth <= width.paneClientWidth + 1,
        `scrollWidth ${width.paneScrollWidth} > clientWidth ${width.paneClientWidth}`,
      );
      check(
        `${width.label} @${width.width}px 控件不重叠`,
        width.overlapCount === 0,
        width.overlaps.join(" / "),
      );
      check(
        `${width.label} @${width.width}px 文档不横溢`,
        width.docScrollWidth <= width.docClientWidth + 1,
        `${width.docScrollWidth} > ${width.docClientWidth}`,
      );
    }
    for (const dialog of measure.dialogs) {
      check(`确认框 @${dialog.width}px 存在`, !dialog.missing);
      if (dialog.missing) continue;
      check(
        `确认框 @${dialog.width}px 无横向溢出`,
        dialog.overflowing.length === 0,
        dialog.overflowing.join(", "),
      );
      check(
        `确认框 @${dialog.width}px 按钮不重叠`,
        dialog.overlapCount === 0,
        dialog.overlaps.join(" / "),
      );
      check(
        `确认框 @${dialog.width}px 内容不超容器`,
        dialog.dialogScrollWidth <= dialog.dialogClientWidth + 1,
        `${dialog.dialogScrollWidth} > ${dialog.dialogClientWidth}`,
      );
    }
  }

  const driveCases = [
    ["firstrun", "state=firstRun&drive=firstrun"],
    ["dirty", "state=configured&drive=dirty"],
    ["keymask", "state=configured&drive=keymask"],
    ["preset", "state=configured&drive=preset"],
    ["guard", "state=configured&drive=guard"],
    ["remove", "state=configured&drive=remove"],
    ["delete", "state=configured&drive=delete"],
    ["retry", "state=fetchFail&drive=retry"],
    ["refetch", "state=configured&drive=refetch"],
    ["detail", "state=configured&drive=detail"],
    ["verify", "state=configured&drive=verify"],
    ["testoptional", "state=configured&drive=testoptional"],
    ["defaultrow", "state=configured&drive=defaultrow"],
    ["genmodel", "state=configured&drive=genmodel"],
    ["gennew", "state=configured&drive=gennew"],
    ["genreserved", "state=configured&drive=genreserved"],
    ["gentest", "state=configured&drive=gentest"],
    ["advanced", "state=configured&drive=advanced"],
    ["addview", "state=configured&drive=addview"],
    ["allselect", "state=configured&drive=allselect"],
    ["feedback", "state=configured&drive=feedback"],
    ["fetchrace", "state=configured&drive=fetchrace"],
    ["profilesync", "state=configured&drive=profilesync"],
    ["emptyrace", "state=firstRun&drive=emptyrace"],
    ["singleedit", "state=configured&drive=singleedit"],
    ["singleeditdiscard", "state=configured&drive=singleeditdiscard"],
    ["singledetail", "state=configured&drive=singledetail"],
  ];
  for (const [name, query] of driveCases) {
    const dom = runEdge(query, `drive:${name}`);
    const result = extractPre(dom, "drive-out");
    check(`点击驱动 ${name} 有结果`, !!result, "未找到 #drive-out JSON");
    if (result) {
      drives[name] = result;
      check(
        `点击驱动 ${name} 无脚本错误`,
        result.errors.length === 0,
        result.errors.join(" | "),
      );
    }
  }

  const first = drives.firstrun?.report;
  if (first) {
    check(
      "空配置直接显示普通新建供应商配置表单",
      first.emptyTitle === "新建供应商配置" &&
        first.configFieldCount === 4 &&
        first.configEditable === true &&
        first.advancedFolded === true,
      JSON.stringify(first),
    );
    check(
      "DOM 无步骤/引导/旧领域术语残留",
      first.guideTermHits.length === 0,
      first.guideTermHits.join(" | "),
    );
    check(
      "没有视觉方向切换条",
      first.directionSwitcherCount === 0,
      String(first.directionSwitcherCount),
    );
    check("普通表单没有摘要态", first.summaryShown === false);
    check("空配置没有测试门槛", first.testButtonVisible === false);
    check("没有手动新增模型入口", first.manualAddEntry === 0);
    check(
      "新建时主按钮是创建供应商配置",
      first.createLabel === "创建供应商配置",
      first.createLabel,
    );
    check(
      "空配置闭环：创建出一个配置",
      first.profileCount === 1,
      String(first.profileCount),
    );
    check(
      "保存后配置表单仍可编辑",
      first.formVisibleAfterSave === true &&
        first.formEditableAfterSave === true,
      `${first.formVisibleAfterSave} / ${first.formEditableAfterSave}`,
    );
    check(
      "保存后不折叠成摘要",
      first.summaryAfterSave === false && first.titleAfterSave === "供应商配置",
      first.titleAfterSave,
    );
    check(
      "保存触发拉取",
      first.fetchAfterSave === "loading" || first.fetchAfterSave === "ok",
      first.fetchAfterSave,
    );
    check("拉取后直接给可搜索清单", first.searchVisible === true);
    check("没有完成按钮", first.completeButton === false);
    check(
      "空配置闭环：列表首屏 8 行",
      first.addRows === 8,
      String(first.addRows),
    );
    check(
      "空配置闭环：添加两个模型",
      first.addedModels === 2,
      String(first.addedModels),
    );
    check(
      "空配置闭环：首个成为默认",
      first.defaultModel === "deepseek-v4.1-flash",
      first.defaultModel,
    );
    check(
      "空配置闭环：默认徽标可见",
      first.defaultBadge === "默认",
      first.defaultBadge,
    );
    check(
      "默认模型出现后测试入口就是行内「测试默认模型」",
      first.testEntryBeforeTest === true && first.addedModels === 2,
      String(first.testEntryBeforeTest),
    );
    check("没有跳过按钮", first.skipButton === false);
    check("没有费用或长度免责声明", first.costDisclaimer === false);
    check(
      "默认模型没有第二套选择器",
      first.defaultControlsBeforeTest.selects.length === 0 &&
        first.defaultControlsBeforeTest.entriesOutsideAddedList.length === 0,
      JSON.stringify(first.defaultControlsBeforeTest.entriesOutsideAddedList),
    );
    check(
      "换默认只从已添加列表发生",
      first.defaultControlsBeforeTest.setDefault.length === 1 &&
        first.defaultControlsBeforeTest.setDefault[0].inAddedRow === true &&
        first.switchTarget === "deepseek-v4-pro",
      JSON.stringify(first.defaultControlsBeforeTest.setDefault),
    );
    check(
      "换默认后测试入口跟到新默认行",
      first.defaultAfterSwitch === "deepseek-v4-pro" &&
        first.defaultControlsAfterSwitch.testDefault.length === 1 &&
        first.defaultControlsAfterSwitch.testDefault[0].rowName ===
          "DeepSeek V4 Pro",
      `${first.defaultAfterSwitch} / ${first.defaultControlsAfterSwitch.testDefault[0]?.rowName}`,
    );
    check(
      "换回默认后恢复",
      first.defaultRestored === "deepseek-v4.1-flash",
      first.defaultRestored,
    );
    check(
      "测试前仍可编辑保存配置，且没有引导文本",
      first.savedNameBeforeTest === "我的 DeepSeek 已改" &&
        first.formEditableBeforeTest === true &&
        first.guideTermHitsBeforeTest.length === 0,
      JSON.stringify(first.guideTermHitsBeforeTest),
    );
    check(
      "测试前新增与切换供应商配置入口都在",
      first.createEntryVisible === true &&
        first.profileSwitcherVisible === true,
      `${first.createEntryVisible} / ${first.profileSwitcherVisible}`,
    );
    check(
      "测试中按钮变正在测试",
      first.testButtonWhileLoading === "正在测试…",
      first.testButtonWhileLoading,
    );
    check(
      "可选测试成功只留一行就近结果",
      first.statusLines === 1 && first.testText === "默认模型可用",
      first.testText,
    );
    check("测试不切换页面", first.viewSwitcherAfterTest === true);
    check(
      "测试通过后配置已验证",
      first.verifiedAfterTest === true && first.unverifiedBadge === false,
    );
    check("空配置闭环：保存后保存栏无按钮", first.saveBarAfterSave === false);
    check("演示控件不在产品面板内", first.demoControlsInPane === 0);
    check("状态观察区不在产品面板内", first.measureAreaInPane === 0);
  } else {
    check("空配置闭环驱动结果存在", false);
  }

  const dirtyReport = drives.dirty?.report;
  if (dirtyReport) {
    check(
      "未保存时持续提示使用已保存配置",
      dirtyReport.dirtyHint === "使用已保存配置；当前有未保存更改",
      dirtyReport.dirtyHint,
    );
    check(
      "手改地址后预设变自定义",
      dirtyReport.presetAfterManualURL === "custom",
      dirtyReport.presetAfterManualURL,
    );
    check("未保存时保存栏可见", dirtyReport.saveBarVisible === true);
    check(
      "未保存时拉取仍成功",
      dirtyReport.fetchStatus === "ok",
      dirtyReport.fetchStatus,
    );
    check(
      "拉取用的是已保存地址",
      dirtyReport.savedBaseURL === "https://api.deepseek.com/v1",
      dirtyReport.savedBaseURL,
    );
    check(
      "草稿里的新地址没被覆盖",
      dirtyReport.draftBaseURL === "https://api.deepseek.com.cn/v2",
      dirtyReport.draftBaseURL,
    );
    check(
      "拉取后提示仍在",
      dirtyReport.dirtyHintAfterFetch === "使用已保存配置；当前有未保存更改",
      dirtyReport.dirtyHintAfterFetch,
    );
    check(
      "拉取后列表出现",
      dirtyReport.addRows === 8,
      String(dirtyReport.addRows),
    );
    check(
      "成功拉取不额外报错",
      dirtyReport.errorTexts.length === 0,
      dirtyReport.errorTexts.join(" | "),
    );
  } else {
    check("未保存拉取驱动结果存在", false);
  }

  const keyReport = drives.keymask?.report;
  if (keyReport) {
    check(
      "已有密钥显示掩码而不是输入框",
      keyReport.keyInputBefore === false && keyReport.keyMaskedBefore === true,
    );
    check("页面上不出现已保存密钥", keyReport.paneContainsKey === false);
    check("点更换密钥才出现输入框", keyReport.keyInputAfter === true);
    check("新密钥输入框是空的", keyReport.keyInputValue === "");
    check("只打开更换密钥不显示保存栏", keyReport.saveBarAfterOpen === false);
    check("填了新密钥才算修改", keyReport.dirtyAfterNewKey === true);
    check(
      "保存新密钥写入配置",
      keyReport.savedKey === "sk-demo-new-key",
      keyReport.savedKey,
    );
    check(
      "保存后回到掩码",
      keyReport.keyMaskedAfter === true &&
        keyReport.paneContainsNewKey === false,
    );
    check("取消更换保留掩码", keyReport.cancelKeepsMask === true);
  } else {
    check("密钥掩码驱动结果存在", false);
  }

  const presetReport = drives.preset?.report;
  if (presetReport) {
    check(
      "选预设填好真实 URL",
      presetReport.urlAfterPreset === "https://api.moonshot.cn/v1",
      presetReport.urlAfterPreset,
    );
    check(
      "选预设不覆盖已改名称",
      presetReport.nameAfterPreset === "手改过的名字",
      presetReport.nameAfterPreset,
    );
    check(
      "手改 URL 后预设自动变自定义",
      presetReport.presetAfterManualURL === "custom",
      presetReport.presetAfterManualURL,
    );
    check("没有返回预设按钮", presetReport.noRestorePresetButton === true);
  } else {
    check("预设驱动结果存在", false);
  }

  const guardReport = drives.guard?.report;
  if (guardReport) {
    check("切换配置弹出未保存确认", guardReport.dialogOpen === true);
    check(
      "确认框三个选项",
      guardReport.dialogButtons.join("/") === "保存并继续/放弃修改/取消",
      guardReport.dialogButtons.join("/"),
    );
    check(
      "确认框打开时聚焦首项",
      guardReport.focusedChoice === "save",
      guardReport.focusedChoice,
    );
    check(
      "取消后留在原配置",
      guardReport.activeAfterCancel === "p1",
      guardReport.activeAfterCancel,
    );
    check(
      "取消后草稿还在",
      guardReport.draftNameAfterCancel === "DeepSeek 临时",
      guardReport.draftNameAfterCancel,
    );
    check(
      "Tab 在确认框内循环",
      guardReport.tabWrapTo === "save",
      guardReport.tabWrapTo,
    );
    check("Escape 关闭确认框", guardReport.escapeClosedDialog === true);
    check(
      "Escape 后仍在原配置",
      guardReport.activeAfterEscape === "p1",
      guardReport.activeAfterEscape,
    );
    check(
      "保存并继续后切到目标配置",
      guardReport.activeAfterSave === "p2",
      guardReport.activeAfterSave,
    );
    check(
      "保存并继续写入名称",
      guardReport.savedNameP1 === "DeepSeek 临时",
      guardReport.savedNameP1,
    );
    check("保存并继续后弹层关闭", guardReport.dialogAfterSave === false);
  } else {
    check("切换保护驱动结果存在", false);
  }

  const removeReport = drives.remove?.report;
  if (removeReport) {
    check(
      "移除后剩一个模型",
      removeReport.modelsAfterRemove === 1,
      String(removeReport.modelsAfterRemove),
    );
    check(
      "移除默认后默认落到下一个",
      removeReport.defaultAfterRemove === "deepseek-v4-pro",
      removeReport.defaultAfterRemove,
    );
    check(
      "撤销条文案可读",
      removeReport.undoText.includes("已移除"),
      removeReport.undoText,
    );
    check(
      "撤销后模型恢复",
      removeReport.modelsAfterUndo === 2,
      String(removeReport.modelsAfterUndo),
    );
    check(
      "撤销后默认恢复",
      removeReport.defaultAfterUndo === "deepseek-v4.1-flash",
      removeReport.defaultAfterUndo,
    );
    check("撤销后撤销条消失", removeReport.undoBarAfterUndo === false);
  } else {
    check("移除撤销驱动结果存在", false);
  }

  const deleteReport = drives.delete?.report;
  if (deleteReport) {
    check(
      "删除确认标题含配置名",
      deleteReport.dialogTitle.includes("DeepSeek 官方"),
      deleteReport.dialogTitle,
    );
    check(
      "有其他配置时说明对话保留并回退",
      deleteReport.dialogBody.includes("已有对话会保留") &&
        deleteReport.dialogBody.includes("回退到「Kimi 官方」"),
      deleteReport.dialogBody,
    );
    check(
      "删除确认默认焦点在取消",
      deleteReport.focusedChoice === "cancel",
      deleteReport.focusedChoice,
    );
    check(
      "危险按钮叫删除配置",
      deleteReport.confirmLabel === "删除配置",
      deleteReport.confirmLabel,
    );
    check(
      "确认后只剩一个配置",
      deleteReport.profileCount === 1,
      String(deleteReport.profileCount),
    );
    check(
      "确认后当前配置切到剩余项",
      deleteReport.activeProfileId === "p2",
      deleteReport.activeProfileId,
    );
    check(
      "确认后选择器同步",
      deleteReport.selectAfterDelete === "p2",
      deleteReport.selectAfterDelete,
    );
    check(
      "没有其他配置时说明不能继续提问",
      deleteReport.lastDialogBody.includes("新建有效配置前不能继续提问"),
      deleteReport.lastDialogBody,
    );
    check(
      "删掉最后配置后回到普通空态新建表单",
      deleteReport.profileCountAfterLastDelete === 0 &&
        deleteReport.emptyTitleAfterLastDelete === "新建供应商配置" &&
        deleteReport.emptyFormFields === 4 &&
        deleteReport.emptyGuideHits.length === 0,
      `${deleteReport.emptyTitleAfterLastDelete} / ${deleteReport.emptyGuideHits.join(", ")}`,
    );
  } else {
    check("删除确认驱动结果存在", false);
  }

  const retryReport = drives.retry?.report;
  if (retryReport) {
    check(
      "首次拉取失败",
      retryReport.statusAfterFail === "error",
      retryReport.statusAfterFail,
    );
    check(
      "失败提示就近且单条",
      retryReport.errorText.includes("拉取失败"),
      retryReport.errorText,
    );
    check(
      "失败后已添加模型保留",
      retryReport.modelsKept === 2,
      String(retryReport.modelsKept),
    );
    check(
      "失败后按钮变成重试",
      retryReport.retryLabel === "重试",
      retryReport.retryLabel,
    );
    check(
      "失败后没有手填兜底入口",
      retryReport.manualFallbackLinks === 0,
      String(retryReport.manualFallbackLinks),
    );
    check(
      "失败后旧列表仍在",
      retryReport.rowsAfterFail === 8,
      String(retryReport.rowsAfterFail),
    );
    check(
      "重试成功",
      retryReport.statusAfterRetry === "ok",
      retryReport.statusAfterRetry,
    );
    check(
      "重试后列表出现",
      retryReport.rowsAfterRetry === 8,
      String(retryReport.rowsAfterRetry),
    );
    check("重试后错误消失", retryReport.errorAfterRetry === false);
  } else {
    check("拉取失败重试驱动结果存在", false);
  }

  const refetchReport = drives.refetch?.report;
  if (refetchReport) {
    check(
      "重新拉取后已添加模型数量不变",
      refetchReport.addedCountAfter === 2,
      String(refetchReport.addedCountAfter),
    );
    check(
      "重新拉取不覆盖用户改过的显示名",
      refetchReport.modelsAfter.find((m) => m.id === "deepseek-v4-pro")
        ?.displayName === "我改过的名字",
      JSON.stringify(refetchReport.modelsAfter),
    );
    check(
      "重新拉取保留默认模型",
      refetchReport.defaultKept === "deepseek-v4.1-flash",
      refetchReport.defaultKept,
    );
  } else {
    check("重新拉取驱动结果存在", false);
  }

  const detailReport = drives.detail?.report;
  if (detailReport) {
    check("点模型打开详情", detailReport.detailOpen === true);
    check(
      "详情里接口模型名只读",
      detailReport.modelIdReadOnly === true &&
        detailReport.modelIdText === "deepseek-v4.1-flash",
      detailReport.modelIdText,
    );
    check("详情改动记为未保存", detailReport.detailDirty === true);
    check("退出详情弹确认", detailReport.guardDialog === true);
    check("放弃后回到列表", detailReport.detailAfterDiscard === false);
    check(
      "放弃不改已保存显示名",
      detailReport.savedDisplayName === "DeepSeek V4.1 Flash",
      detailReport.savedDisplayName,
    );
    check(
      "保存模型后写入",
      detailReport.savedAfterSave === "我的主力模型",
      detailReport.savedAfterSave,
    );
  } else {
    check("模型详情驱动结果存在", false);
  }

  const unsavedChoices = JSON.stringify(["保存并继续", "放弃修改", "取消"]);
  const singleEditReport = drives.singleedit?.report;
  if (singleEditReport) {
    check(
      "配置有未保存改动时点编辑先弹确认",
      singleEditReport.dialogTitle === "还有未保存的更改",
      singleEditReport.dialogTitle,
    );
    check(
      "确认框仍是保存并继续/放弃修改/取消",
      JSON.stringify(singleEditReport.dialogButtons) === unsavedChoices,
      (singleEditReport.dialogButtons || []).join(" / "),
    );
    check(
      "确认前不进入模型详情",
      singleEditReport.detailBeforeChoice === false,
    );
    check(
      "确认前只有一条保存栏",
      singleEditReport.saveBarsBeforeChoice === 1,
      String(singleEditReport.saveBarsBeforeChoice),
    );
    check(
      "取消后留在原状",
      singleEditReport.detailAfterCancel === false &&
        singleEditReport.dirtyAfterCancel === true &&
        singleEditReport.draftBaseURLAfterCancel ===
          "https://api.deepseek.com.cn/v2",
      `${singleEditReport.detailAfterCancel} / ${singleEditReport.dirtyAfterCancel} / ${singleEditReport.draftBaseURLAfterCancel}`,
    );
    check(
      "取消后仍只有一条保存栏",
      singleEditReport.saveBarsAfterCancel === 1,
      String(singleEditReport.saveBarsAfterCancel),
    );
    check(
      "保存并继续后进入模型详情",
      singleEditReport.detailAfterSave === true,
    );
    check(
      "保存并继续只提交配置草稿",
      singleEditReport.savedBaseURL === "https://api.deepseek.com.cn/v2" &&
        singleEditReport.draftDirtyAfterSave === false,
      `${singleEditReport.savedBaseURL} / ${singleEditReport.draftDirtyAfterSave}`,
    );
    check(
      "详情里只有一条保存栏",
      singleEditReport.saveBarsInDetail === 1,
      String(singleEditReport.saveBarsInDetail),
    );
    check(
      "详情里唯一的保存入口是保存模型",
      JSON.stringify(singleEditReport.saveBarLabels) ===
        JSON.stringify(["保存模型"]),
      (singleEditReport.saveBarLabels || []).join(" / "),
    );
    check(
      "详情里没有配置表单控件",
      singleEditReport.draftFieldsInDetail === 0,
      String(singleEditReport.draftFieldsInDetail),
    );
    check(
      "详情里配置收起为只读摘要",
      singleEditReport.configSummary.includes(
        "https://api.deepseek.com.cn/v2",
      ) && singleEditReport.configSummaryHasMask === true,
      singleEditReport.configSummary,
    );
    check(
      "只读摘要说明返回后可改",
      singleEditReport.configNote.includes("返回模型列表"),
      singleEditReport.configNote,
    );
    check(
      "详情有改动时仍只有一条保存栏",
      singleEditReport.saveBarsWhileDetailDirty === 1 &&
        singleEditReport.draftFieldsWhileDetailDirty === 0,
      `${singleEditReport.saveBarsWhileDetailDirty} / ${singleEditReport.draftFieldsWhileDetailDirty}`,
    );
    check(
      "详情有改动时返回仍先确认",
      JSON.stringify(singleEditReport.closeDialogButtons) === unsavedChoices,
      (singleEditReport.closeDialogButtons || []).join(" / "),
    );
    check(
      "返回确认期间只有一条保存栏",
      singleEditReport.saveBarsWhileCloseDialog === 1,
      String(singleEditReport.saveBarsWhileCloseDialog),
    );
    check("放弃后回到模型列表", singleEditReport.detailAfterDiscard === false);
    check(
      "返回列表后配置恢复可编辑",
      singleEditReport.draftFieldsAfterReturn === 4,
      String(singleEditReport.draftFieldsAfterReturn),
    );
    check(
      "返回列表后配置没有残留草稿",
      singleEditReport.draftDirtyAfterReturn === false &&
        singleEditReport.saveBarsAfterReturn <= 1 &&
        !(singleEditReport.saveBarTextsAfterReturn || []).some((text) =>
          text.includes("有未保存的更改"),
        ),
      `${singleEditReport.draftDirtyAfterReturn} / ${singleEditReport.saveBarsAfterReturn} / ${(singleEditReport.saveBarTextsAfterReturn || []).join(" | ")}`,
    );
    check(
      "返回列表后高级设置仍默认折叠",
      singleEditReport.advancedCollapsedAfterReturn === true,
      String(singleEditReport.advancedCollapsedAfterReturn),
    );
    check(
      "返回列表后模型视图切换回来",
      singleEditReport.viewSwitcherAfterReturn === true,
    );
  } else {
    check("单编辑器驱动结果存在", false);
  }

  const singleDiscardReport = drives.singleeditdiscard?.report;
  if (singleDiscardReport) {
    check("放弃修改后进入详情", singleDiscardReport.detailOpen === true);
    check(
      "放弃修改只丢配置草稿",
      singleDiscardReport.draftBaseURL === "https://api.deepseek.com/v1" &&
        singleDiscardReport.savedBaseURL === "https://api.deepseek.com/v1" &&
        singleDiscardReport.draftDirty === false,
      `${singleDiscardReport.draftBaseURL} / ${singleDiscardReport.savedBaseURL} / ${singleDiscardReport.draftDirty}`,
    );
    check(
      "放弃后详情里只有一条保存栏",
      singleDiscardReport.saveBarCount === 1,
      String(singleDiscardReport.saveBarCount),
    );
    check(
      "放弃后详情里没有配置控件",
      singleDiscardReport.draftFieldCount === 0,
      String(singleDiscardReport.draftFieldCount),
    );
    check(
      "放弃后不再提示使用已保存配置",
      singleDiscardReport.dirtyHint === false,
    );
  } else {
    check("放弃修改驱动结果存在", false);
  }

  const singleDetailReport = drives.singledetail?.report;
  if (singleDetailReport) {
    check(
      "详情打开时配置保存栏消失",
      singleDetailReport.saveBarsInDetail === 1,
      String(singleDetailReport.saveBarsInDetail),
    );
    check("详情改动记为未保存", singleDetailReport.detailDirty === true);
    check(
      "详情态不显示拉取、新增配置、切换配置、删除入口",
      singleDetailReport.deleteEntryInDetail === false &&
        singleDetailReport.fetchEntryInDetail === false &&
        singleDetailReport.createEntryInDetail === false &&
        singleDetailReport.switcherInDetail === false,
      JSON.stringify(singleDetailReport),
    );
    check(
      "详情保存后回到列表",
      singleDetailReport.detailAfterSave === false &&
        singleDetailReport.savedDisplayName === "我的主力模型",
      `${singleDetailReport.detailAfterSave} / ${singleDetailReport.savedDisplayName}`,
    );
    check(
      "保存后配置恢复可编辑",
      singleDetailReport.draftFieldCountAfterSave === 2 &&
        singleDetailReport.saveBarCountAfterSave === 0,
      `${singleDetailReport.draftFieldCountAfterSave} / ${singleDetailReport.saveBarCountAfterSave}`,
    );
  } else {
    check("详情单草稿驱动结果存在", false);
  }

  const optionalReport = drives.testoptional?.report;
  if (optionalReport) {
    check(
      "配置表单和可选测试入口同屏",
      optionalReport.formVisible === true &&
        optionalReport.testLabel === "测试默认模型",
      optionalReport.testLabel,
    );
    check(
      "测试失败就近显示原因且可重试",
      optionalReport.afterFailError.includes("默认模型没有响应") &&
        optionalReport.afterFailLabel === "测试默认模型",
      optionalReport.afterFailError,
    );
    check(
      "测试失败不阻塞编辑与新增",
      optionalReport.afterFailFormEditable === true &&
        optionalReport.afterFailCreateVisible === true &&
        optionalReport.afterFailDefaultControls.setDefault.length === 1,
    );
    check(
      "测试失败没有第二套默认模型控件",
      optionalReport.afterFailDefaultControls.selects.length === 0 &&
        optionalReport.afterFailDefaultControls.entriesOutsideAddedList
          .length === 0,
      JSON.stringify(
        optionalReport.afterFailDefaultControls.entriesOutsideAddedList,
      ),
    );
    check(
      "重试成功后成功只一行",
      optionalReport.afterRetryStatusLines === 1,
      String(optionalReport.afterRetryStatusLines),
    );
    check(
      "重试成功后文案",
      optionalReport.afterRetryText === "默认模型可用",
      optionalReport.afterRetryText,
    );
    check("测试后仍在同一页面", optionalReport.afterRetrySwitcher === true);
  } else {
    check("可选测试驱动结果存在", false);
  }

  const verifyReport = drives.verify?.report;
  if (verifyReport) {
    check("老配置初始就是已验证", verifyReport.verifiedBefore === true);
    check(
      "改配置后只标未验证",
      verifyReport.verifiedAfterEdit === false &&
        verifyReport.unverifiedBadge === true,
    );
    check("未验证时给出测试入口", verifyReport.testEntryVisible === true);
    check(
      "测试通过后恢复已验证",
      verifyReport.verifiedAfterTest === true &&
        verifyReport.unverifiedBadgeAfterTest === false,
    );
    check(
      "日常测试结果只一行",
      verifyReport.statusLines === 1,
      String(verifyReport.statusLines),
    );
  } else {
    check("改配置后未验证驱动结果存在", false);
  }

  const rowReport = drives.defaultrow?.report;
  if (rowReport) {
    check(
      "日常页默认模型只有已添加列表一套入口",
      rowReport.before.selects.length === 0 &&
        rowReport.before.setDefault.length === 1 &&
        rowReport.before.testDefault.length === 1 &&
        rowReport.before.entriesOutsideAddedList.length === 0,
      JSON.stringify({
        selects: rowReport.before.selects.map((e) => e.selector),
        outside: rowReport.before.entriesOutsideAddedList,
      }),
    );
    check(
      "日常页测试入口在默认行",
      rowReport.before.testDefault[0].rowName === "DeepSeek V4.1 Flash",
      rowReport.before.testDefault[0].rowName,
    );
    check(
      "切换默认只从已添加列表发生",
      rowReport.switchTarget === "deepseek-v4-pro" &&
        rowReport.defaultAfterSwitch === "DeepSeek V4 Pro" &&
        rowReport.afterSwitch.selects.length === 0 &&
        rowReport.afterSwitch.entriesOutsideAddedList.length === 0,
      `${rowReport.switchTarget} / ${rowReport.defaultAfterSwitch}`,
    );
    check(
      "换默认后测试入口跟到新默认行",
      rowReport.afterSwitch.testDefault[0].rowName === "DeepSeek V4 Pro" &&
        rowReport.afterSwitch.setDefault[0].rowName === "DeepSeek V4.1 Flash",
      JSON.stringify({
        test: rowReport.afterSwitch.testDefault.map((e) => e.rowName),
        set: rowReport.afterSwitch.setDefault.map((e) => e.rowName),
      }),
    );
    check("换默认丢弃旧测试结果", rowReport.oldResultDropped === true);
    check(
      "换默认后测试结果归属新默认",
      rowReport.testModelAfterSwitch === "deepseek-v4-pro" &&
        rowReport.statusAfterSecondTest === "默认模型可用" &&
        rowReport.afterSecondTest.testDefault[0].rowName === "DeepSeek V4 Pro",
      `${rowReport.testModelAfterSwitch} / ${rowReport.statusAfterSecondTest}`,
    );
  } else {
    check("日常页默认模型入口驱动结果存在", false);
  }

  const advancedReport = drives.advanced?.report;
  if (advancedReport) {
    check("供应商高级区默认折叠", advancedReport.level1OpenBefore === false);
    check("供应商高级区可展开", advancedReport.level1Open === true);
    check("额外 JSON 输入存在", advancedReport.extraJSONField === true);
    check(
      "供应商高级区没有生成参数控件",
      advancedReport.providerGenerationInputs === 0,
      String(advancedReport.providerGenerationInputs),
    );
    check(
      "供应商字段示例已移除",
      advancedReport.fieldExampleRows === 0,
      String(advancedReport.fieldExampleRows),
    );
    check("公共 JSON 算未保存更改", advancedReport.dirtyAfterJSON === true);
    check(
      "保存公共 JSON 不触发拉取",
      advancedReport.fetchStatusAfterJSON === "ok",
      advancedReport.fetchStatusAfterJSON,
    );
    check(
      "保存后公共 JSON 写入配置",
      advancedReport.savedExtra === '{"extra_flag":true}',
      advancedReport.savedExtra,
    );
    check(
      "只改名称和 JSON 保存不拉取",
      advancedReport.requestSeqUnchanged === true,
    );
    check(
      "保存后保存栏只剩文案",
      advancedReport.saveBarButtonsAfterSave === 0,
      String(advancedReport.saveBarButtonsAfterSave),
    );
    check(
      "保存后短暂显示已保存",
      advancedReport.flashText === "已保存",
      advancedReport.flashText,
    );
    check("保存提示随后消失", advancedReport.saveBarAfterFlash === false);
    check("保存后高级区仍展开", advancedReport.advancedOpenAfterSave === true);
  } else {
    check("供应商高级区驱动结果存在", false);
  }

  const genModelReport = drives.genmodel?.report;
  if (genModelReport) {
    check(
      "legacy 说明明确是旧参数迁移到模型",
      genModelReport.legacyNote.includes("旧参数已迁移到模型") &&
        genModelReport.legacyNote.includes("新添加的模型不发送"),
      genModelReport.legacyNote,
    );
    check(
      "DOM 路径 A/B 初始 effective body 相同来源",
      genModelReport.initialA.temperature === 0.2 &&
        genModelReport.initialB.temperature === 0.2 &&
        genModelReport.initialA.max_tokens === 4096,
      `${JSON.stringify(genModelReport.initialA)} / ${JSON.stringify(genModelReport.initialB)}`,
    );
    check(
      "供应商保存不顺带保存模型且不发请求",
      genModelReport.providerSavedName === "DeepSeek 改名" &&
        JSON.stringify(genModelReport.modelAAfterProviderSave) ===
          JSON.stringify(genModelReport.initialA) &&
        genModelReport.logBeforeProviderSave ===
          genModelReport.logAfterProviderSave,
    );
    check(
      "模型详情只有唯一保存栏",
      genModelReport.detailOpen === true &&
        genModelReport.saveBarsInDetail === 1,
      String(genModelReport.saveBarsInDetail),
    );
    check(
      "详情高级组摘要表达启用状态",
      genModelReport.detailSummary === "已启用 3 项" &&
        genModelReport.detailCheckboxes.length === 3 &&
        genModelReport.detailCheckboxes.every((entry) => entry[1] === true),
      genModelReport.detailSummary,
    );
    check(
      "非数字在模型详情行内报错且不关闭详情",
      genModelReport.numberError.includes("有效数字") &&
        genModelReport.detailStillOpen === true,
      genModelReport.numberError,
    );
    check(
      "保存 B 后 A/B effective body 独立",
      genModelReport.afterA.temperature === 0.2 &&
        genModelReport.afterB.temperature === 0.4 &&
        genModelReport.afterA.model === "deepseek-v4.1-flash" &&
        genModelReport.afterB.model === "deepseek-v4-pro",
      `${JSON.stringify(genModelReport.afterA)} / ${JSON.stringify(genModelReport.afterB)}`,
    );
    check(
      "另一模型摘要仍为已启用 3 项",
      genModelReport.otherSummary === "已启用 3 项" &&
        genModelReport.otherBody.temperature === 0.2,
      genModelReport.otherSummary,
    );
  } else {
    check("模型生成参数 DOM 驱动结果存在", false);
  }

  const genNewReport = drives.gennew?.report;
  if (genNewReport) {
    check(
      "DOM 新模型默认不发送三项",
      genNewReport.added === true &&
        Object.values(genNewReport.addedParams).every(
          (item) => !item.enabled,
        ) &&
        !["temperature", "max_tokens", "top_p"].some((key) =>
          Object.prototype.hasOwnProperty.call(genNewReport.bodyBefore, key),
        ),
      JSON.stringify(genNewReport.bodyBefore),
    );
    check(
      "新模型摘要写未自定义",
      genNewReport.detailSummary === "未自定义（使用接口默认）" &&
        genNewReport.checkboxes.every((entry) => entry[1] === false) &&
        genNewReport.valuesDisabled.every((disabled) => disabled === true),
      genNewReport.detailSummary,
    );
    check(
      "勾选后占位值才进入请求体且旧模型不变",
      genNewReport.bodyAfter.temperature === 0.2 &&
        genNewReport.oldBody.temperature === 0.2,
      `${JSON.stringify(genNewReport.bodyAfter)} / ${JSON.stringify(genNewReport.oldBody)}`,
    );
  } else {
    check("新模型生成参数 DOM 驱动结果存在", false);
  }

  const genReservedReport = drives.genreserved?.report;
  if (genReservedReport) {
    check(
      "公共 JSON reserved key 在供应商区独立报错",
      genReservedReport.reservedError.includes(
        "请到具体模型的高级生成参数中设置",
      ) &&
        genReservedReport.savedExtra === "" &&
        genReservedReport.dirtyAfterReserved === true,
      genReservedReport.reservedError,
    );
    check(
      "reserved 报错不产生第二份草稿或保存栏",
      genReservedReport.saveBarsAfterReserved === 1 &&
        genReservedReport.saveBarsFinal === 1,
      `${genReservedReport.saveBarsAfterReserved} / ${genReservedReport.saveBarsFinal}`,
    );
    check(
      "合法公共 JSON 不占用生成参数键",
      genReservedReport.savedValidExtra === '{"extra_flag":true}' &&
        genReservedReport.bodyAfterValid.extra_flag === true &&
        genReservedReport.bodyAfterValid.temperature === 0.2,
      JSON.stringify(genReservedReport.bodyAfterValid),
    );
    check(
      "非法 JSON 报错且不发请求",
      genReservedReport.invalidError.includes("JSON") &&
        genReservedReport.logUnchanged === true,
      genReservedReport.invalidError,
    );
  } else {
    check("公共 JSON reserved key DOM 驱动结果存在", false);
  }

  const genTestReport = drives.gentest?.report;
  if (genTestReport) {
    check(
      "不兼容 fixture 用保存后的请求体失败",
      genTestReport.bodyBefore?.temperature === 0.2 &&
        genTestReport.failBody?.temperature === 0.2 &&
        genTestReport.failText.includes("不支持 temperature"),
      `${genTestReport.failText} / ${JSON.stringify(genTestReport.bodyBefore)} / ${JSON.stringify(genTestReport.failBody)}`,
    );
    check(
      "失败只在一处反馈且给出编辑动作",
      genTestReport.statusCountAfterFail === 1 &&
        genTestReport.editActionCount === 1 &&
        genTestReport.testRequestsAfterFail === 1,
      `${genTestReport.statusCountAfterFail} / ${genTestReport.editActionCount} / ${genTestReport.testRequestsAfterFail}`,
    );
    check(
      "编辑这个模型进入对应模型详情",
      genTestReport.detailModel === "o5-preview" &&
        !Object.prototype.hasOwnProperty.call(
          genTestReport.bodyAfterEdit,
          "temperature",
        ) &&
        genTestReport.testStatusAfterEdit === "idle",
      JSON.stringify(genTestReport.bodyAfterEdit),
    );
    check(
      "关闭参数后重新测试成功且无自动重试",
      genTestReport.retryText === "默认模型可用" &&
        genTestReport.statusCountAfterRetry === 1 &&
        genTestReport.testRequestsAfterRetry === 2,
      `${genTestReport.retryText} / ${genTestReport.testRequestsAfterRetry}`,
    );
    check(
      "同供应商另一模型仍独立可用",
      genTestReport.otherBody.temperature === 0.2 &&
        genTestReport.otherText === "默认模型可用" &&
        genTestReport.totalTestRequests === 3,
      `${JSON.stringify(genTestReport.otherBody)} / ${genTestReport.totalTestRequests}`,
    );
  } else {
    check("不兼容模型测试闭环 DOM 驱动结果存在", false);
  }

  const addReport = drives.addview?.report;
  if (addReport) {
    check(
      "默认隐藏已添加",
      addReport.countDefault === "共 21 个 · 已选 0 个",
      addReport.countDefault,
    );
    check(
      "默认没有已添加行",
      addReport.addedRowsDefault === 0,
      String(addReport.addedRowsDefault),
    );
    check(
      "显示已添加开关标注数量",
      addReport.showAddedLabel === "显示已添加（2）",
      addReport.showAddedLabel,
    );
    check(
      "打开后总数变为 23",
      addReport.countWithAdded === "共 23 个 · 已选 0 个",
      addReport.countWithAdded,
    );
    check(
      "打开后已添加行可见",
      addReport.addedRowsShown === 2,
      String(addReport.addedRowsShown),
    );
    check(
      "搜索按名过滤",
      addReport.countAfterSearch === "共 2 个 · 已选 0 个",
      addReport.countAfterSearch,
    );
    check(
      "搜索结果行数",
      addReport.rowsAfterSearch === 2,
      String(addReport.rowsAfterSearch),
    );
    check(
      "能力信息不依赖 hover",
      addReport.titleAttributes === 0,
      String(addReport.titleAttributes),
    );
    check(
      "批量栏显示已选数",
      addReport.countAfterSelect === "共 2 个 · 已选 1 个",
      addReport.countAfterSelect,
    );
    check(
      "添加按钮带数量",
      addReport.addButtonText === "添加选中的模型（1）",
      addReport.addButtonText,
    );
    check(
      "添加后模型数",
      addReport.addedAfterAdd === 3,
      String(addReport.addedAfterAdd),
    );
    check(
      "添加后选择归零",
      addReport.selectionReset === 0,
      String(addReport.selectionReset),
    );
    check(
      "添加后没有额外状态播报",
      addReport.statusElements === 0,
      String(addReport.statusElements),
    );
  } else {
    check("添加模型驱动结果存在", false);
  }

  const allSelectReport = drives.allselect?.report;
  if (allSelectReport) {
    check(
      "已添加视图没有拉取按钮或错误出口",
      allSelectReport.fetchButtonsInAdded === 0 &&
        allSelectReport.statusInAdded === 0,
      `${allSelectReport.fetchButtonsInAdded} / ${allSelectReport.statusInAdded}`,
    );
    check(
      "添加视图拉取入口唯一并与搜索同行同高",
      allSelectReport.fetchButtonsInAdd === 1 &&
        allSelectReport.searchRow.row === true &&
        Math.abs(allSelectReport.searchRow.centerDelta) <= 1 &&
        Math.abs(allSelectReport.searchRow.bottomDelta) <= 1 &&
        Math.abs(allSelectReport.searchRow.heightDelta) <= 1 &&
        allSelectReport.searchRow.fetchRightOfSearch > 0,
      JSON.stringify(allSelectReport.searchRow),
    );
    check(
      "全选按钮 DOM 只有一套且无范围变体",
      JSON.stringify(allSelectReport.allSelectLabels) ===
        JSON.stringify(["全选"]) && allSelectReport.scopeLabelHits.length === 0,
      `${JSON.stringify(allSelectReport.allSelectLabels)} / ${allSelectReport.scopeLabelHits.join(",")}`,
    );
    check(
      "远程 23 项已有 2 项时一次全选为 21 项",
      allSelectReport.remoteCount === 23 &&
        allSelectReport.addedCountBefore === 2 &&
        allSelectReport.selectedAfterAll === 21 &&
        allSelectReport.expectedSelected === 21 &&
        allSelectReport.matchesAllUnadded === true &&
        allSelectReport.addedInSelection === 0,
      `${allSelectReport.remoteCount} / ${allSelectReport.addedCountBefore} / ${allSelectReport.selectedAfterAll}`,
    );
    check(
      "全选跨 8 项分页边界",
      allSelectReport.pageCount === 3 &&
        allSelectReport.selectedAcrossPages === true,
      `${allSelectReport.pageCount} / ${allSelectReport.selectedAfterAll}`,
    );
    check(
      "选中数与批量栏包含不可见项",
      allSelectReport.countTextAfterAll === "共 21 个 · 已选 21 个" &&
        allSelectReport.addButtonAfterAll === "添加选中的模型（21）",
      `${allSelectReport.countTextAfterAll} / ${allSelectReport.addButtonAfterAll}`,
    );
    check(
      "激活只命中 1 项的搜索后仍选中 21 项",
      allSelectReport.visibleRowsAfterSearch === 1 &&
        allSelectReport.selectedAfterSearch === 21 &&
        allSelectReport.countTextAfterSearch === "共 1 个 · 已选 21 个" &&
        allSelectReport.addButtonAfterSearch === "添加选中的模型（21）",
      `${allSelectReport.visibleRowsAfterSearch} / ${allSelectReport.selectedAfterSearch} / ${allSelectReport.countTextAfterSearch}`,
    );
    check(
      "清空选择归零并禁用批量按钮",
      allSelectReport.selectedAfterClear === 0 &&
        allSelectReport.clearDisabledAfterClear === true &&
        allSelectReport.addDisabledAfterClear === true,
      `${allSelectReport.selectedAfterClear} / ${allSelectReport.clearDisabledAfterClear} / ${allSelectReport.addDisabledAfterClear}`,
    );
    check(
      "全部添加跳过已存在项且无截断",
      allSelectReport.addedCountAfter === 23 &&
        allSelectReport.uniqueAddedCount === 23 &&
        allSelectReport.addedKept === true &&
        allSelectReport.selectedAfterAdd === 0 &&
        allSelectReport.viewAfterAdd === "added" &&
        allSelectReport.fetchButtonsAfterAdd === 0,
      `${allSelectReport.addedCountAfter} / ${allSelectReport.uniqueAddedCount} / ${allSelectReport.fetchButtonsAfterAdd}`,
    );
    check(
      "其他供应商选择不污染当前供应商",
      allSelectReport.p2SelectedAfterSwitch === 0 &&
        allSelectReport.p2SelectedAfterAll === 22 &&
        allSelectReport.p1UnchangedWhileOnP2 === 23 &&
        allSelectReport.backSelected === 0 &&
        allSelectReport.backModels === 23,
      `${allSelectReport.p2SelectedAfterAll} / ${allSelectReport.backSelected} / ${allSelectReport.backModels}`,
    );
  } else {
    check("全选与拉取位置驱动结果存在", false);
  }

  const feedbackReport = drives.feedback?.report;
  if (feedbackReport) {
    check(
      "错误只出现一处",
      feedbackReport.errorCount === 1,
      String(feedbackReport.errorCount),
    );
    check(
      "错误文案就近",
      feedbackReport.errorText.includes("拉取失败"),
      feedbackReport.errorText,
    );
    check(
      "失败按钮变重试",
      feedbackReport.fetchButtonLabel === "重试",
      feedbackReport.fetchButtonLabel,
    );
    check(
      "改输入后错误清除",
      feedbackReport.errorAfterInput === 0,
      String(feedbackReport.errorAfterInput),
    );
    check(
      "清除后按钮恢复原标签",
      feedbackReport.fetchButtonLabelAfterClear === "重新拉取模型列表",
      feedbackReport.fetchButtonLabelAfterClear,
    );
    check(
      "测试中只改按钮",
      feedbackReport.testButtonWhileLoading === "正在测试…",
      feedbackReport.testButtonWhileLoading,
    );
    check(
      "测试中不播报额外状态",
      feedbackReport.statusWhileLoading === 0,
      String(feedbackReport.statusWhileLoading),
    );
    check(
      "测试结果只一行",
      feedbackReport.statusLines === 1,
      String(feedbackReport.statusLines),
    );
    check(
      "测试结果文案",
      feedbackReport.testText === "默认模型可用",
      feedbackReport.testText,
    );
    check(
      "测试后按钮恢复",
      feedbackReport.testButtonAfter === "测试默认模型",
      feedbackReport.testButtonAfter,
    );
  } else {
    check("反馈唯一性驱动结果存在", false);
  }

  const raceReport = drives.fetchrace?.report;
  if (raceReport) {
    check(
      "拉取中按钮是正在拉取",
      raceReport.labelWhileInflight === "正在拉取…",
      raceReport.labelWhileInflight,
    );
    check(
      "拉取中连续保存以最后一次为准",
      raceReport.requestSeqAfterSave === 3 &&
        raceReport.savedBaseURL === "https://api.deepseek.com/v3" &&
        raceReport.draftBaseURL === "https://api.deepseek.com/v3",
      `${raceReport.requestSeqAfterSave} / ${raceReport.savedBaseURL} / ${raceReport.draftBaseURL}`,
    );
    check(
      "拉取中保存后状态收敛",
      raceReport.fetchStatus === "ok",
      raceReport.fetchStatus,
    );
    check(
      "拉取中保存后不残留 inflight",
      raceReport.inflightRequestId === null,
      String(raceReport.inflightRequestId),
    );
    check(
      "最新保存的请求结果被接受",
      raceReport.lastAction === "拉取到 23 个模型",
      raceReport.lastAction,
    );
    check(
      "拉取中保存后按钮恢复可点",
      raceReport.buttonDisabled === false &&
        raceReport.buttonLabel === "重新拉取模型列表",
      `${raceReport.buttonLabel} disabled=${raceReport.buttonDisabled}`,
    );
    check(
      "拉取中保存后没有错误",
      raceReport.errorTexts.length === 0,
      raceReport.errorTexts.join(" | "),
    );
    check(
      "拉取中保存后列表可用",
      raceReport.addRows === 8,
      String(raceReport.addRows),
    );
    check(
      "竞态后仍可手动重试",
      raceReport.retryStatus === "ok" && raceReport.retryRows === 8,
      `${raceReport.retryStatus} / ${raceReport.retryRows}`,
    );
  } else {
    check("拉取中保存连接字段驱动结果存在", false);
  }

  const emptyRaceReport = drives.emptyrace?.report;
  if (emptyRaceReport) {
    check(
      "空配置创建后自动拉取",
      emptyRaceReport.fetchStatusAfterCreate === "loading",
      emptyRaceReport.fetchStatusAfterCreate,
    );
    check(
      "空配置拉取中保存后不停在加载",
      emptyRaceReport.fetchStatus === "ok" &&
        emptyRaceReport.inflightRequestId === null,
      `${emptyRaceReport.fetchStatus} / ${emptyRaceReport.inflightRequestId}`,
    );
    check(
      "空配置创建后表单不消失",
      emptyRaceReport.formVisibleAfterCreate === true &&
        emptyRaceReport.formVisibleAfterSave === true,
    );
    check(
      "空配置拉取中保存后按钮可点",
      emptyRaceReport.buttonDisabled === false,
      `${emptyRaceReport.buttonLabel} disabled=${emptyRaceReport.buttonDisabled}`,
    );
    check(
      "空配置保存后清单可添加",
      emptyRaceReport.addRows === 8,
      String(emptyRaceReport.addRows),
    );
    check(
      "空配置保存后不再显示空态",
      emptyRaceReport.emptyTexts.length === 0,
      emptyRaceReport.emptyTexts.join(" | "),
    );
    check(
      "最新保存的请求结果被接受（空配置）",
      emptyRaceReport.lastAction === "拉取到 23 个模型",
      emptyRaceReport.lastAction,
    );
  } else {
    check("空配置拉取中保存驱动结果存在", false);
  }
}

const syncReport = drives.profilesync?.report;
if (syncReport) {
  check(
    "DOM无“当前供应商配置：”归属说明",
    syncReport.initialScopeHits.length === 0 &&
      syncReport.creatingScopeHits.length === 0 &&
      syncReport.finalScopeHits.length === 0,
    JSON.stringify([
      syncReport.initialScopeHits,
      syncReport.creatingScopeHits,
      syncReport.finalScopeHits,
    ]),
  );
  check(
    "点新增后表单是新建且上方显示未保存临时态",
    syncReport.creatingHeading === "新建供应商配置（未保存）" &&
      syncReport.creatingDraftKind === "new" &&
      syncReport.creatingProfileCount === 2 &&
      syncReport.creatingOriginProfileId === "p1",
    `${syncReport.creatingHeading} / ${syncReport.creatingDraftKind} / ${syncReport.creatingOriginProfileId}`,
  );
  check(
    "新工作区下拉当前项为新建临时态",
    syncReport.creatingSwitcherValue === P.NEW_PROFILE_ID &&
      syncReport.creatingSwitcherText === "新建供应商配置（未保存）",
    `${syncReport.creatingSwitcherValue} / ${syncReport.creatingSwitcherText}`,
  );
  check(
    "点新增后下方模型区没有任何旧供应商残留",
    syncReport.creatingRows === 0 &&
      syncReport.creatingAddedModels === 0 &&
      syncReport.creatingRemoteModels === 0 &&
      syncReport.creatingTestEntries === 0 &&
      syncReport.creatingFetchErrors === 0 &&
      syncReport.creatingStatuses === 0 &&
      syncReport.creatingUndoBars === 0 &&
      syncReport.creatingDirtyHints === 0 &&
      syncReport.creatingCountText === "" &&
      syncReport.creatingLeaks.length === 0,
    JSON.stringify(syncReport.creatingLeaks),
  );
  check(
    "新建待保存模型区没有拉取按钮和空工具行",
    syncReport.creatingFetchActionCount === 0 &&
      syncReport.creatingFetchButtonCount === 0 &&
      syncReport.creatingModelToolbarCount === 0 &&
      syncReport.creatingModelLeftoverCount === 0 &&
      syncReport.creatingModelChildCount === 1 &&
      JSON.stringify(syncReport.creatingModelChildClasses) ===
        JSON.stringify(["block-head"]),
    JSON.stringify([
      syncReport.creatingFetchActionCount,
      syncReport.creatingFetchButtonCount,
      syncReport.creatingModelToolbarCount,
      syncReport.creatingModelLeftoverCount,
      syncReport.creatingModelChildClasses,
    ]),
  );
  check(
    "新建待保存模型标题同行提示可见",
    syncReport.creatingModelNoteText === "保存后自动拉取模型" &&
      syncReport.creatingModelNoteVisible === true &&
      syncReport.creatingModelNoteSameRow === true,
    `${syncReport.creatingModelNoteText} / visible=${syncReport.creatingModelNoteVisible} / sameRow=${syncReport.creatingModelNoteSameRow} / y=${syncReport.creatingModelTitleCenterY},${syncReport.creatingModelNoteCenterY}`,
  );
  check(
    "新建待保存模型区没有额外按钮空行",
    syncReport.creatingModelBlockHeight !== null &&
      syncReport.creatingModelHeadHeight !== null &&
      syncReport.creatingModelHeadHeight <= 28 &&
      syncReport.creatingModelBlockHeight -
        syncReport.creatingModelHeadHeight <=
        16,
    `block=${syncReport.creatingModelBlockHeight} / head=${syncReport.creatingModelHeadHeight}`,
  );
  check(
    "取消新建恢复A的模型、拉取反馈、测试与选择",
    syncReport.cancelProfileId === "p1" &&
      syncReport.cancelOrigin === null &&
      JSON.stringify(syncReport.cancelRowNames) ===
        JSON.stringify(["DeepSeek V4.1 Flash", "DeepSeek V4 Pro"]) &&
      syncReport.cancelSelectedCount === 1 &&
      syncReport.cancelFetchError === false &&
      syncReport.cancelFetchState === "error" &&
      syncReport.cancelTestResult === "默认模型可用",
    `${JSON.stringify(syncReport.cancelRowNames)} / ${syncReport.cancelFetchState} / ${syncReport.cancelFetchError}`,
  );
  check(
    "A拉取飞行中点新增后旧响应不写新当前",
    syncReport.inflightBeforeCreate === "p1" &&
      syncReport.inflightAfterCreate === "p1" &&
      syncReport.createFetchStatus === "idle" &&
      syncReport.afterOldResponseProfileId === P.NEW_PROFILE_ID &&
      syncReport.afterOldResponseFetchStatus === "idle" &&
      syncReport.afterOldResponseRows === 0,
    `${syncReport.inflightAfterCreate} / ${syncReport.afterOldResponseFetchStatus} / ${syncReport.afterOldResponseRows}`,
  );
  check(
    "新建草稿选择旧供应商弹出未保存守卫",
    syncReport.createGuardDialog === true &&
      syncReport.createGuardProfileId === P.NEW_PROFILE_ID,
    `${syncReport.createGuardDialog} / ${syncReport.createGuardProfileId}`,
  );
  check(
    "保存新B后成为当前身份并自动拉取",
    syncReport.savedProfileId === "p3" &&
      syncReport.savedProfileCount === 3 &&
      syncReport.savedFetchStatus === "loading" &&
      syncReport.savedInflightProfile === "p3" &&
      syncReport.savedDraftKind === "edit" &&
      syncReport.savedOrigin === null,
    `${syncReport.savedProfileId} / ${syncReport.savedFetchStatus} / ${syncReport.savedInflightProfile}`,
  );
  check(
    "新B拉取自己的模型且A保存数据仍在",
    syncReport.bRemoteModels === 23 &&
      syncReport.bAddedModels === 0 &&
      syncReport.bRemoteKeys.includes("p3") &&
      syncReport.p1ModelsStill === 2 &&
      syncReport.p1RemoteStill === 23,
    JSON.stringify([
      syncReport.bRemoteModels,
      syncReport.bAddedModels,
      syncReport.p1ModelsStill,
    ]),
  );
  check(
    "新B首个添加模型成为默认并有测试入口",
    JSON.stringify(syncReport.bAddedNames) === JSON.stringify(["GLM-4.6"]) &&
      syncReport.bDefault === "glm-4.6" &&
      syncReport.bTestEntry === true,
    `${syncReport.bAddedNames.join(",")} / ${syncReport.bDefault}`,
  );
  check(
    "A/B/K多次切换后模型、配置与拉取反馈同步",
    syncReport.aSync.profileId === "p1" &&
      syncReport.aSync.draftName === "DeepSeek 官方" &&
      syncReport.aSync.extraJSON === "" &&
      JSON.stringify(syncReport.aSync.rows) ===
        JSON.stringify(["DeepSeek V4.1 Flash", "DeepSeek V4 Pro"]) &&
      syncReport.bSync.profileId === "p3" &&
      syncReport.bSync.draftName === "备用供应商 B" &&
      JSON.stringify(syncReport.bSync.rows) === JSON.stringify(["GLM-4.6"]) &&
      syncReport.kSync.profileId === "p2" &&
      syncReport.kSync.draftName === "Kimi 官方" &&
      JSON.stringify(syncReport.kSync.rows) === JSON.stringify(["Kimi K2.5"]) &&
      JSON.stringify(syncReport.finalRows) ===
        JSON.stringify(["DeepSeek V4.1 Flash", "DeepSeek V4 Pro"]),
    JSON.stringify([
      syncReport.aSync.rows,
      syncReport.bSync.rows,
      syncReport.kSync.rows,
    ]),
  );
  check(
    "切换后选择集合与测试目标归零到当前供应商",
    syncReport.aSync.selected === 0 &&
      syncReport.bSync.selected === 0 &&
      syncReport.kSync.selected === 0 &&
      syncReport.aSync.testStatus === "idle" &&
      syncReport.bSync.testStatus === "idle" &&
      syncReport.kSync.testStatus === "idle",
    JSON.stringify([
      syncReport.aSync.selected,
      syncReport.bSync.selected,
      syncReport.kSync.selected,
    ]),
  );
  check(
    "默认模型仍只有已添加列表一套入口",
    syncReport.finalDefaultControls.selects.length === 0 &&
      syncReport.finalDefaultControls.entriesOutsideAddedList.length === 0 &&
      syncReport.finalDefaultControls.setDefault.length === 1,
    JSON.stringify(syncReport.finalDefaultControls.entriesOutsideAddedList),
  );
} else {
  check("供应商配置与模型同步驱动结果存在", false);
}

/* ---------- 4. 报告 ---------- */

const report = {
  file: "prototype/preferences-interaction-prototype.html",
  edge,
  pageSize: P.PAGE_SIZE,
  checkCount: checks.length,
  measure,
  drives: Object.fromEntries(
    Object.entries(drives).map(([name, value]) => [name, value.report]),
  ),
  browserRuns,
  checks,
  failures,
  ok: failures.length === 0,
};

console.log(JSON.stringify(report, null, 2));
for (const failure of failures) console.error(`verify: ${failure}`);
process.exit(failures.length === 0 ? 0 : 1);
