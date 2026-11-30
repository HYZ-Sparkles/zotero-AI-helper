import { describe, expect, it } from "vitest";
import type { RemoteModel } from "../../src/modules/prefs/diagnostics";
import {
  buildModelPage,
  clampPage,
  filterModels,
  formatCount,
  MODEL_PAGE_SIZE,
  pageCount,
  remoteBadges,
  remoteHint,
  selectAllFiltered,
  selectedModels,
} from "../../src/modules/prefs/modelList";
import type { ModelListState } from "../../src/modules/prefs/modelList";

function remote(id: string, extra: Partial<RemoteModel> = {}): RemoteModel {
  return {
    id,
    multimodal: false,
    showReasoning: true,
    reasoningLevels: [],
    ...extra,
  };
}

function state(models: RemoteModel[]): ModelListState {
  return {
    models,
    known: new Set<string>(),
    selected: new Set<string>(),
    query: "",
    page: 0,
  };
}

function many(count: number): RemoteModel[] {
  return Array.from({ length: count }, (_, index) =>
    remote(`model-${String(index).padStart(3, "0")}`, {
      displayName: `Model ${index}`,
      contextWindow: (index + 1) * 1000,
    }),
  );
}

describe("分页边界", () => {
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
    expect(empty.emptyText).toContain("尚未拉取模型");
    expect(
      buildModelPage({ ...state([remote("a")]), query: "zzz" }).emptyText,
    ).toBe("没有匹配的模型");
  });
});

describe("搜索与勾选", () => {
  it("filterModels 按 id 与显示名忽略大小写过滤", () => {
    const models = [
      remote("deepseek-chat", { displayName: "DeepSeek Chat" }),
      remote("GLM-4.6"),
      remote("kimi-k2"),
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

  it("跨页、跨搜索保留勾选，全选只作用于当前筛选结果", () => {
    const models = Array.from({ length: 45 }, (_, index) =>
      remote(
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

  it("selectAllFiltered 跳过已添加项且不改动原状态", () => {
    const models = [
      remote("a"),
      remote("b"),
      remote("chat-1"),
      remote("chat-2"),
    ];
    const current = state(models);
    current.known.add("b");
    current.selected.add("a");
    current.query = "chat";

    const next = selectAllFiltered(current);
    expect([...next].sort()).toEqual(["a", "chat-1", "chat-2"]);
    expect(next.has("b")).toBe(false);
    expect([...current.selected]).toEqual(["a"]);
  });

  it("selectedModels 按接口顺序返回并忽略未知勾选", () => {
    expect(
      selectedModels([remote("a"), remote("b")], new Set(["b", "ghost"])).map(
        (model) => model.id,
      ),
    ).toEqual(["b"]);
    expect(formatCount(103, 0)).toBe("共 103 个 · 已选 0 个");
  });

  it("已添加行不参与勾选并显示置灰文案", () => {
    const view = buildModelPage({
      models: [remote("a"), remote("b")],
      known: new Set(["a"]),
      selected: new Set(["a", "b"]),
      query: "",
      page: 0,
    });
    expect(view.rows[0].added).toBe(true);
    expect(view.rows[0].checked).toBe(false);
    expect(view.rows[0].name).toContain("已添加");
    expect(view.rows[0].sub).toBe("已添加，不重复创建");
    expect(view.rows[1].checked).toBe(true);
  });
});

describe("徽标与悬停说明", () => {
  it("remoteBadges 只标「有」的能力，不出现否定徽标", () => {
    const full = remote("deepseek-v4-pro", {
      displayName: "DeepSeek V4 Pro",
      contextWindow: 128000,
      multimodal: true,
      showReasoning: true,
    });
    const badges = remoteBadges(full);
    expect(badges.map((badge) => badge.text)).toEqual(["128K", "图片", "思考"]);
    expect(badges.every((badge) => !badge.muted)).toBe(true);
    expect(remoteBadges(remote("bare"))).toEqual([
      { text: "仅 ID · 能力未知", muted: true },
    ]);

    for (const model of [
      full,
      remote("bare"),
      remote("x", { contextWindow: 4096 }),
    ]) {
      const text = remoteBadges(model)
        .map((badge) => badge.text)
        .join(" ");
      expect(text).not.toMatch(/不支持|无思考|不含图片|未声明/);
    }
  });

  it("remoteHint 只放完整能力说明，不含「（不自动填写）」", () => {
    const hint = remoteHint(
      remote("deepseek-v4-pro", {
        displayName: "DeepSeek V4 Pro",
        contextWindow: 128000,
        multimodal: true,
        showReasoning: true,
        reasoningLevels: ["low", "medium", "high"],
      }),
    );
    expect(hint).toContain("接口模型名 deepseek-v4-pro");
    expect(hint).toContain("上下文窗口 128000 tokens");
    expect(hint).toContain("支持图片输入");
    expect(hint).toContain("已声明思考能力");
    expect(hint).toContain("可用思考档位 low / medium / high");
    expect(hint).not.toContain("（不自动填写）");

    const bareHint = remoteHint(remote("bare"));
    expect(bareHint).toContain("接口只返回 ID，能力按默认值处理");
    expect(bareHint).not.toContain("不自动填写");
  });
});
