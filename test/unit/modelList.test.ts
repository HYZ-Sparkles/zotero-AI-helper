import { describe, expect, it } from "vitest";
import type { ModelListEntry } from "../../src/modules/prefs/modelTest";
import { createModel } from "../../src/modules/profiles/schema";
import {
  addedModelRows,
  buildModelPage,
  clampPage,
  filterModels,
  formatCount,
  listEntryBadges,
  listEntryHint,
  MODEL_PAGE_SIZE,
  pageCount,
  selectAllUnadded,
  selectedModels,
  splitModelSub,
} from "../../src/modules/prefs/modelList";
import type { ModelListState } from "../../src/modules/prefs/modelList";

function entry(
  id: string,
  extra: Partial<ModelListEntry> = {},
): ModelListEntry {
  return {
    id,
    multimodal: false,
    showReasoning: true,
    ...extra,
  };
}

function state(models: ModelListEntry[]): ModelListState {
  return {
    models,
    known: new Set<string>(),
    selected: new Set<string>(),
    query: "",
    page: 0,
    showAdded: false,
  };
}

function many(count: number): ModelListEntry[] {
  return Array.from({ length: count }, (_, index) =>
    entry(`model-${String(index).padStart(3, "0")}`, {
      displayName: `Model ${index}`,
      contextWindow: (index + 1) * 1000,
    }),
  );
}

describe("S2-7.2 分页边界", () => {
  it("每页 20 条，pageCount 与 clampPage 夹紧越界页", () => {
    expect(MODEL_PAGE_SIZE).toBe(20);
    expect(pageCount(0)).toBe(1);
    expect(pageCount(20)).toBe(1);
    expect(pageCount(21)).toBe(2);
    expect(pageCount(103)).toBe(6);
    expect(clampPage(-3, 103)).toBe(0);
    expect(clampPage(99, 103)).toBe(5);
    expect(clampPage(2, 0)).toBe(0);
  });

  it("100+ 模型首屏只渲染 20 条，末页只剩余数", () => {
    const models = many(103);
    const first = buildModelPage(state(models));
    expect(first.total).toBe(103);
    expect(first.pageCount).toBe(6);
    expect(first.rows).toHaveLength(20);
    expect(first.rows[0].id).toBe("model-000");
    expect(first.rows[19].id).toBe("model-019");
    expect(first.rows.every((row) => !row.checked)).toBe(true);
    expect(first.emptyText).toBe("");

    const last = buildModelPage({ ...state(models), page: 5 });
    expect(last.rows).toHaveLength(3);
    expect(last.rows[0].id).toBe("model-100");
    expect(buildModelPage({ ...state(models), page: 99 }).page).toBe(5);
  });

  it("注入 100+ 模型仍每页 20 行且每行带 hover 与徽标", () => {
    const view = buildModelPage(state(many(103)));
    expect(view.rows).toHaveLength(20);
    expect(view.pageCount).toBe(6);
    for (const row of view.rows) {
      expect(row.hover).toContain(`接口模型名 ${row.id}`);
      expect(row.badges.length).toBeGreaterThan(0);
      expect(row.badges.some((badge) => badge.text === "思考")).toBe(true);
    }
    expect(view.rows[0].badges.map((badge) => badge.text)).toContain("1K");
  });

  it("未拉取与无匹配时给内联空态文案", () => {
    const empty = buildModelPage(state([]));
    expect(empty.rows).toHaveLength(0);
    expect(empty.pageCount).toBe(1);
    expect(empty.emptyText).toContain("还没有拉取到模型");
    expect(
      buildModelPage({ ...state([entry("a")]), query: "zzz" }).emptyText,
    ).toBe("没有匹配的模型");
  });
});

describe("S2-7.2 搜索与勾选", () => {
  it("filterModels 按 id 与显示名忽略大小写过滤", () => {
    const models = [
      entry("deepseek-chat", { displayName: "DeepSeek Chat" }),
      entry("GLM-4.6"),
      entry("kimi-k2"),
    ];
    expect(filterModels(models, "glm").map((model) => model.id)).toEqual([
      "GLM-4.6",
    ]);
    expect(filterModels(models, "DeepSeek").map((model) => model.id)).toEqual([
      "deepseek-chat",
    ]);
    expect(filterModels(models, "  ")).toHaveLength(3);
    expect(filterModels(models, "nope")).toEqual([]);
  });

  it("跨页、跨搜索保留勾选，计数始终反映真实选择", () => {
    const models = Array.from({ length: 45 }, (_, index) =>
      entry(
        index < 20
          ? `alpha-${String(index).padStart(2, "0")}`
          : `beta-${index}`,
      ),
    );
    const current = state(models);
    const first = buildModelPage(current);
    expect(first.rows).toHaveLength(20);
    current.selected.add(first.rows[0].id);
    current.selected.add(first.rows[19].id);

    const second = buildModelPage({ ...current, page: 1 });
    expect(second.rows).toHaveLength(20);
    current.selected.add(second.rows[0].id);

    const back = buildModelPage({ ...current, page: 0 });
    expect(back.rows.filter((row) => row.checked)).toHaveLength(2);
    expect(back.selectedCount).toBe(3);

    const searched = buildModelPage({ ...current, query: "beta", page: 0 });
    expect(searched.total).toBe(25);
    expect(searched.rows).toHaveLength(20);
    expect(searched.rows.filter((row) => row.checked)).toHaveLength(1);
    expect(searched.selectedCount).toBe(3);
    expect(
      selectedModels(models, current.selected).map((model) => model.id),
    ).toEqual(["alpha-00", "alpha-19", "beta-20"]);
  });

  it("selectAllUnadded 跳过已添加项、忽略搜索与分页且不改动原状态", () => {
    const models = [entry("a"), entry("b"), entry("chat-1"), entry("chat-2")];
    const current = state(models);
    current.known.add("b");
    current.selected.add("a");
    current.query = "chat";
    current.page = 1;

    const next = selectAllUnadded(current);
    expect([...next].sort()).toEqual(["a", "chat-1", "chat-2"]);
    expect(next.has("b")).toBe(false);
    expect([...current.selected]).toEqual(["a"]);
  });

  it("全选覆盖 100+ 模型里全部未添加项，跨分页且不受搜索影响", () => {
    const models = many(103);
    const current = state(models);
    current.known.add("model-000");
    current.query = "model-01";
    current.page = 3;

    const next = selectAllUnadded(current);
    expect(next.size).toBe(102);
    expect(next.has("model-000")).toBe(false);
    expect(next.has("model-102")).toBe(true);
  });

  it("selectedModels 按接口顺序返回并忽略未知勾选", () => {
    expect(
      selectedModels([entry("a"), entry("b")], new Set(["b", "ghost"])).map(
        (model) => model.id,
      ),
    ).toEqual(["b"]);
    expect(formatCount(103, 0)).toBe("共 103 个 · 已选 0 个");
  });

  it("已添加行不参与勾选并显示置灰文案", () => {
    const view = buildModelPage({
      models: [entry("a"), entry("b")],
      known: new Set(["a"]),
      selected: new Set(["a", "b"]),
      query: "",
      page: 0,
      showAdded: true,
    });
    expect(view.rows[0].added).toBe(true);
    expect(view.rows[0].checked).toBe(false);
    expect(view.rows[0].name).toContain("已添加");
    expect(view.rows[0].sub).toBe("已添加，不重复创建");
    expect(view.rows[1].checked).toBe(true);
  });
});

describe("S2-7.2 已添加与添加模型两个视图", () => {
  it("添加视图默认隐藏已添加的模型，打开显示已添加后只读置灰", () => {
    const models = [entry("a"), entry("b"), entry("c")];
    const hidden = buildModelPage({
      models,
      known: new Set(["a"]),
      selected: new Set<string>(),
      query: "",
      page: 0,
      showAdded: false,
    });
    expect(hidden.rows.map((row) => row.id)).toEqual(["b", "c"]);
    expect(hidden.total).toBe(2);
    expect(hidden.addedCount).toBe(1);

    const shown = buildModelPage({
      models,
      known: new Set(["a"]),
      selected: new Set<string>(),
      query: "",
      page: 0,
      showAdded: true,
    });
    expect(shown.rows.map((row) => row.id)).toEqual(["a", "b", "c"]);
    expect(shown.rows[0].added).toBe(true);
    expect(shown.rows[0].checked).toBe(false);
    expect(shown.addedCount).toBe(1);
  });

  it("匹配的模型全都添加过时提示打开显示已添加", () => {
    const view = buildModelPage({
      models: [entry("a")],
      known: new Set(["a"]),
      selected: new Set<string>(),
      query: "",
      page: 0,
      showAdded: false,
    });
    expect(view.rows).toHaveLength(0);
    expect(view.addedCount).toBe(1);
    expect(view.emptyText).toBe(
      "匹配的模型都已经添加过了。勾选「显示已添加」可以查看。",
    );
  });

  it("隐藏已添加后分页按可见行重算，末页只剩余数", () => {
    const models = many(25);
    const current: ModelListState = {
      ...state(models),
      known: new Set(["model-000", "model-024"]),
    };
    const first = buildModelPage(current);
    expect(first.total).toBe(23);
    expect(first.pageCount).toBe(2);
    expect(first.rows).toHaveLength(20);
    const last = buildModelPage({ ...current, page: 1 });
    expect(last.rows).toHaveLength(3);
    expect(last.rows.map((row) => row.id)).not.toContain("model-024");
  });
});

describe("S2-7.2 模型行", () => {
  it("有别名时第一行显示显示名，第二行显示接口模型名与上下文窗口，默认模型带默认徽标", () => {
    const rows = addedModelRows([
      createModel({
        modelName: "deepseek-v4-pro",
        displayName: "DeepSeek V4 Pro",
        contextWindow: 128000,
        multimodal: true,
        isDefault: true,
      }),
      createModel({ modelName: "kimi-k2" }),
    ]);

    expect(rows[0].name).toBe("DeepSeek V4 Pro");
    expect(rows[0].sub).toBe("deepseek-v4-pro · 128K");
    expect(rows[0].badges.map((badge) => badge.text)).toEqual(["图片", "思考"]);
    expect(rows[0].isDefault).toBe(true);
    expect(rows[0].hasSecondLine).toBe(true);
    expect(rows[1].name).toBe("kimi-k2");
    expect(rows[1].sub).toBe("");
    expect(rows[1].badges.map((badge) => badge.text)).toEqual(["思考"]);
    expect(rows[1].isDefault).toBe(false);
  });

  it("显示名与接口模型名相同时不重复接口模型名，有上下文窗口时只显示窗口", () => {
    const same = createModel({
      modelName: "kimi-k2",
      displayName: "kimi-k2",
      contextWindow: 256000,
    });
    same.showReasoning = false;
    const [row] = addedModelRows([same]);

    expect(row.name).toBe("kimi-k2");
    expect(row.sub).toBe("256K");
    expect(row.badges).toEqual([]);
    expect(row.hasSecondLine).toBe(true);
  });

  it("无别名、无上下文窗口且无任何徽标时隐藏第二行，也不出现否定徽标", () => {
    const bare = createModel({ modelName: "legacy-bare" });
    bare.showReasoning = false;
    const [row] = addedModelRows([bare]);

    expect(row.sub).toBe("");
    expect(row.badges).toEqual([]);
    expect(row.hasSecondLine).toBe(false);
    expect(row.verifyState).toBe("unverified");
  });

  it("思考能力与已选强度合并为单枚徽标，多模态单独一枚，不出现否定徽标", () => {
    const withEffort = createModel({ modelName: "effort-visible" });
    withEffort.reasoningLevels = ["low", "high"];
    withEffort.reasoningEffort = "high";
    const effortHidden = createModel({ modelName: "effort-hidden" });
    effortHidden.showReasoning = false;
    effortHidden.reasoningLevels = ["low"];
    effortHidden.reasoningEffort = "low";
    const reasoningOnly = createModel({ modelName: "reasoning-only" });
    const imageOnly = createModel({
      modelName: "image-only",
      multimodal: true,
    });
    imageOnly.showReasoning = false;

    const rows = addedModelRows([
      withEffort,
      effortHidden,
      reasoningOnly,
      imageOnly,
    ]);

    expect(rows[0].badges.map((badge) => badge.text)).toEqual(["思考 · high"]);
    expect(rows[0].badges[0].tone).toBe("effort");
    expect(rows[0].badges[0].title).toBe("已选思考强度 high");
    expect(rows[1].badges.map((badge) => badge.text)).toEqual(["强度 · low"]);
    expect(rows[1].badges[0].tone).toBe("effort-muted");
    expect(rows[1].badges[0].title).toBe("已关闭思考过程，已选思考强度 low");
    expect(rows[2].badges.map((badge) => badge.text)).toEqual(["思考"]);
    expect(rows[2].badges[0].tone).toBe("capability");
    expect(rows[2].badges[0].title).toBe("显示思考过程");
    expect(rows[3].badges.map((badge) => badge.text)).toEqual(["图片"]);
    expect(rows[3].badges[0].title).toBe("支持图片输入");

    const all = rows
      .flatMap((row) => row.badges.map((badge) => badge.text))
      .join(" ");
    expect(all).not.toMatch(/不支持|无思考|不含图片|仅 ID/);
  });

  it("验证状态四态与悬停说明逐行透传", () => {
    const model = createModel({ modelName: "verify-state" });

    const [unverified] = addedModelRows([model]);
    expect(unverified.verifyState).toBe("unverified");
    expect(unverified.verifyHint).toBe(
      "未验证：新添加，或修改了模型参数 / 供应商地址或密钥后尚未测试",
    );

    const [testing] = addedModelRows([model], () => ({ state: "testing" }));
    expect(testing.verifyState).toBe("testing");
    expect(testing.verifyHint).to.contain("正在测试");

    const [verified] = addedModelRows([model], () => ({
      state: "verified",
      elapsedMs: 42,
    }));
    expect(verified.verifyState).toBe("verified");
    expect(verified.verifyHint).toBe(
      "已验证：当前已保存配置测试通过（耗时 42 ms）",
    );

    const [failed] = addedModelRows([model], () => ({
      state: "failed",
      failureText: "测试失败：服务端返回 400（HTTP 400）",
    }));
    expect(failed.verifyState).toBe("failed");
    expect(failed.verifyHint).toBe("测试失败：服务端返回 400（HTTP 400）");
  });
});

describe("S2-7.2 徽标与悬停说明", () => {
  it("listEntryBadges 只标「有」的能力，不出现否定徽标", () => {
    const full = entry("deepseek-v4-pro", {
      displayName: "DeepSeek V4 Pro",
      contextWindow: 128000,
      multimodal: true,
      showReasoning: true,
    });
    const badges = listEntryBadges(full);
    expect(badges.map((badge) => badge.text)).toEqual(["128K", "图片", "思考"]);
    expect(badges.every((badge) => badge.tone !== "muted")).toBe(true);
    expect(listEntryBadges(entry("bare"))).toEqual([
      {
        text: "仅 ID · 能力未知",
        tone: "muted",
        title: "接口只返回 ID，未提供上下文窗口或能力元数据",
      },
    ]);

    for (const model of [
      full,
      entry("bare"),
      entry("x", { contextWindow: 4096 }),
    ]) {
      const text = listEntryBadges(model)
        .map((badge) => badge.text)
        .join(" ");
      expect(text).not.toMatch(/不支持|无思考|不含图片|未声明/);
    }
  });

  it("listEntryHint 只放完整能力说明，不含「（不自动填写）」", () => {
    const hint = listEntryHint(
      entry("deepseek-v4-pro", {
        displayName: "DeepSeek V4 Pro",
        contextWindow: 128000,
        multimodal: true,
        showReasoning: true,
        effort: {
          levels: ["low", "medium", "high"],
          defaultLevel: "medium",
        },
      }),
    );
    expect(hint).toContain("接口模型名 deepseek-v4-pro");
    expect(hint).toContain("上下文窗口 128000 tokens");
    expect(hint).toContain("支持图片输入");
    expect(hint).toContain("已声明思考能力");
    expect(hint).toContain("可用思考强度 low / medium / high，接口默认 medium");
    expect(hint).not.toContain("（不自动填写）");

    const bareHint = listEntryHint(entry("bare"));
    expect(bareHint).toContain("接口只返回 ID，能力按默认值处理");
    expect(bareHint).not.toContain("不自动填写");
  });
});

describe("S2-7.2 副行的接口模型名与元信息分段", () => {
  it("「· 512K」这类后缀单独成段，不跟接口模型名连成一串", () => {
    expect(splitModelSub("agi-tongji-edu/DeepSeek-V4.1-Flash · 512K")).toEqual({
      head: "agi-tongji-edu/DeepSeek-V4.1-Flash",
      tail: " · 512K",
    });
    expect(splitModelSub("deepseek-v4-pro · 128K")).toEqual({
      head: "deepseek-v4-pro",
      tail: " · 128K",
    });
  });

  it("没有元信息后缀时整串留在前段，不凭空造分隔符", () => {
    expect(splitModelSub("kimi-k2")).toEqual({ head: "kimi-k2", tail: "" });
    expect(splitModelSub("仅 ID · 能力未知")).toEqual({
      head: "仅 ID",
      tail: " · 能力未知",
    });
  });

  it("只按最后一个分隔符切：接口模型名自身含「·」时不误拆", () => {
    expect(splitModelSub("vendor · group/model · 64K")).toEqual({
      head: "vendor · group/model",
      tail: " · 64K",
    });
  });
});
