import type { ModelListEntry } from "./modelTest";
import { reasoningLevelsFor } from "./reasoningLevels";
import type { Model } from "../profiles/schema";

/** 产品每页只渲染 20 条，DOM 节点数恒定；原型截图用的 8 条不进产品。 */
export const MODEL_PAGE_SIZE = 20;

export interface ModelBadge {
  text: string;
  muted: boolean;
}

export interface ModelRow {
  id: string;
  name: string;
  sub: string;
  hover: string;
  badges: ModelBadge[];
  added: boolean;
  checked: boolean;
}

export interface ModelListState {
  models: ModelListEntry[];
  /** 当前清单所属配置的接口地址；悬停提示据此补内置表里的「关」。 */
  baseURL?: string;
  known: Set<string>;
  selected: Set<string>;
  query: string;
  page: number;
  /** 添加视图默认隐藏已添加的模型，打开后才以只读置灰行列出。 */
  showAdded: boolean;
}

export interface ModelPage {
  rows: ModelRow[];
  total: number;
  /** 当前搜索命中的清单条目里已添加的数量，用于「显示已添加（n）」与全添加过的空态。 */
  addedCount: number;
  selectedCount: number;
  page: number;
  pageCount: number;
  emptyText: string;
}

export interface AddedModelRow {
  id: string;
  name: string;
  sub: string;
  badges: ModelBadge[];
  isDefault: boolean;
}

/** 接口只返回 id 时没有任何能力元数据，按插件默认值处理。 */
function hasCapabilityMetadata(entry: ModelListEntry): boolean {
  return (
    !!entry.displayName ||
    (typeof entry.contextWindow === "number" && entry.contextWindow > 0) ||
    entry.multimodal ||
    (entry.effort?.levels.length ?? 0) > 0 ||
    entry.showReasoning === false
  );
}

/** 徽标只标「有」的能力，绝不出现「不支持图片 / 无思考过程」这类否定徽标。 */
export function listEntryBadges(entry: ModelListEntry): ModelBadge[] {
  if (!hasCapabilityMetadata(entry)) {
    return [{ text: "仅 ID · 能力未知", muted: true }];
  }
  const badges: ModelBadge[] = [];
  if (typeof entry.contextWindow === "number" && entry.contextWindow > 0) {
    badges.push({
      text: `${Math.round(entry.contextWindow / 1000)}K`,
      muted: false,
    });
  }
  if (entry.multimodal) {
    badges.push({ text: "图片", muted: false });
  }
  if (entry.showReasoning) {
    badges.push({ text: "思考", muted: false });
  }
  return badges.length ? badges : [{ text: "仅 ID · 能力未知", muted: true }];
}

export function listEntryHint(entry: ModelListEntry, baseURL = ""): string {
  const parts = [`接口模型名 ${entry.id}`];
  parts.push(
    typeof entry.contextWindow === "number" && entry.contextWindow > 0
      ? `上下文窗口 ${entry.contextWindow} tokens`
      : "上下文窗口未提供",
  );
  parts.push(entry.multimodal ? "支持图片输入" : "不含图片输入");
  parts.push(entry.showReasoning ? "已声明思考能力" : "未声明思考能力");
  const effort = entry.effort;
  if (effort?.levels.length) {
    const offered = baseURL
      ? reasoningLevelsFor(baseURL, entry.id, effort.levels)
      : effort.levels;
    const levels = `可用思考强度 ${offered.join(" / ")}`;
    parts.push(
      effort.defaultLevel
        ? `${levels}，接口默认 ${effort.defaultLevel}`
        : levels,
    );
  }
  if (!hasCapabilityMetadata(entry)) {
    parts.push("接口只返回 ID，能力按默认值处理");
  }
  return parts.join(" · ");
}

export function formatCount(total: number, selectedCount: number): string {
  return `共 ${total} 个 · 已选 ${selectedCount} 个`;
}

export function filterModels(
  models: ModelListEntry[],
  query: string,
): ModelListEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return models;
  }
  return models.filter(
    (model) =>
      model.id.toLowerCase().includes(q) ||
      (model.displayName ?? "").toLowerCase().includes(q),
  );
}

export function pageCount(total: number): number {
  return Math.max(1, Math.ceil(total / MODEL_PAGE_SIZE));
}

export function clampPage(page: number, total: number): number {
  return Math.min(Math.max(page, 0), pageCount(total) - 1);
}

/** 搜索与分页都只影响当前渲染，勾选状态留在 state.selected 里跨页/跨搜索保留。 */
export function buildModelPage(state: ModelListState): ModelPage {
  const matched = filterModels(state.models, state.query);
  const addedCount = matched.filter((model) =>
    state.known.has(model.id),
  ).length;
  const visible = state.showAdded
    ? matched
    : matched.filter((model) => !state.known.has(model.id));
  const total = visible.length;
  const pages = pageCount(total);
  const page = clampPage(state.page, total);
  const rows = visible
    .slice(page * MODEL_PAGE_SIZE, (page + 1) * MODEL_PAGE_SIZE)
    .map((entry) => {
      const added = state.known.has(entry.id);
      const idOnly = !hasCapabilityMetadata(entry);
      return {
        id: entry.id,
        name: `${entry.displayName || entry.id}${added ? " · 已添加" : ""}`,
        sub: added
          ? "已添加，不重复创建"
          : idOnly
            ? "仅返回 ID，能力按默认值处理"
            : entry.displayName
              ? entry.id
              : "接口模型名即显示名",
        hover: listEntryHint(entry, state.baseURL),
        badges: listEntryBadges(entry),
        added,
        checked: !added && state.selected.has(entry.id),
      };
    });
  const emptyText = !state.models.length
    ? "还没有拉取到模型。点「拉取」从已保存的配置拉取。"
    : !total && addedCount
      ? "匹配的模型都已经添加过了。勾选「显示已添加」可以查看。"
      : !total
        ? "没有匹配的模型"
        : "";
  return {
    rows,
    total,
    addedCount,
    selectedCount: state.selected.size,
    page,
    pageCount: pages,
    emptyText,
  };
}

/** 唯一的「全选」：当前供应商的模型清单里全部未添加的模型，跨分页且忽略搜索。 */
export function selectAllUnadded(state: ModelListState): Set<string> {
  const next = new Set(state.selected);
  for (const model of state.models) {
    if (!state.known.has(model.id)) {
      next.add(model.id);
    }
  }
  return next;
}

export function selectedModels(
  models: ModelListEntry[],
  selected: Set<string>,
): ModelListEntry[] {
  return models.filter((model) => selected.has(model.id));
}

/**
 * 副行拆成「接口模型名」与「不可断开的元信息」两段：`· 512K` 这类后缀单独落到行首
 * 会读成列表项，长接口模型名折行时它必须跟着前一段走。
 */
export function splitModelSub(sub: string): { head: string; tail: string } {
  const at = sub.lastIndexOf(" · ");
  if (at < 0) {
    return { head: sub, tail: "" };
  }
  return { head: sub.slice(0, at), tail: sub.slice(at) };
}

/** 模型只按落盘顺序列出，不引入任何推荐排序。 */
export function addedModelRows(
  models: Model[],
  verified = true,
): AddedModelRow[] {
  return models.map((model) => {
    const badges: ModelBadge[] = model.isDefault
      ? [{ text: "默认", muted: false }]
      : [];
    if (model.isDefault && !verified) {
      badges.push({ text: "未验证", muted: true });
    }
    badges.push(...storedCapabilityBadges(model));
    const window = model.contextWindow;
    return {
      id: model.id,
      name: model.displayName || model.modelName,
      sub:
        typeof window === "number" && window > 0
          ? `${model.modelName} · ${Math.round(window / 1000)}K`
          : model.modelName,
      badges,
      isDefault: model.isDefault,
    };
  });
}

/** 能力徽标来自落盘的模型字段：拉取不会改动它们，能力信息因此不依赖悬停。 */
function storedCapabilityBadges(model: Model): ModelBadge[] {
  const badges: ModelBadge[] = [];
  if (model.multimodal) {
    badges.push({ text: "图片", muted: false });
  }
  if (model.showReasoning) {
    badges.push({ text: "思考", muted: false });
  }
  return badges.length ? badges : [{ text: "仅 ID · 能力未知", muted: true }];
}
