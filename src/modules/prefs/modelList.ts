import type { RemoteModel } from "./diagnostics";
import type { Model } from "../profiles/schema";

/** 产品每页只渲染 20 条，DOM 节点数恒定；原型截图用的 8 条不进产品。 */
export const MODEL_PAGE_SIZE = 20;

export interface RemoteBadge {
  text: string;
  muted: boolean;
}

export interface ModelRow {
  id: string;
  name: string;
  sub: string;
  hover: string;
  badges: RemoteBadge[];
  added: boolean;
  checked: boolean;
}

export interface ModelListState {
  models: RemoteModel[];
  known: Set<string>;
  selected: Set<string>;
  query: string;
  page: number;
  /** 添加视图默认隐藏已添加模型，打开后才以只读置灰行列出。 */
  showAdded: boolean;
}

export interface ModelPage {
  rows: ModelRow[];
  total: number;
  /** 当前搜索命中的远程模型里已添加的数量，用于「显示已添加（n）」与全添加过的空态。 */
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
  badges: RemoteBadge[];
  isDefault: boolean;
}

/** 接口只返回 id 时没有任何能力元数据，按插件默认值处理。 */
function hasCapabilityMetadata(remote: RemoteModel): boolean {
  return (
    !!remote.displayName ||
    (typeof remote.contextWindow === "number" && remote.contextWindow > 0) ||
    remote.multimodal ||
    remote.reasoningLevels.length > 0 ||
    remote.showReasoning === false
  );
}

/** 徽标只标「有」的能力，绝不出现「不支持图片 / 无思考」这类否定徽标。 */
export function remoteBadges(remote: RemoteModel): RemoteBadge[] {
  if (!hasCapabilityMetadata(remote)) {
    return [{ text: "仅 ID · 能力未知", muted: true }];
  }
  const badges: RemoteBadge[] = [];
  if (typeof remote.contextWindow === "number" && remote.contextWindow > 0) {
    badges.push({
      text: `${Math.round(remote.contextWindow / 1000)}K`,
      muted: false,
    });
  }
  if (remote.multimodal) {
    badges.push({ text: "图片", muted: false });
  }
  if (remote.showReasoning) {
    badges.push({ text: "思考", muted: false });
  }
  return badges.length ? badges : [{ text: "仅 ID · 能力未知", muted: true }];
}

export function remoteHint(remote: RemoteModel): string {
  const parts = [`接口模型名 ${remote.id}`];
  parts.push(
    typeof remote.contextWindow === "number" && remote.contextWindow > 0
      ? `上下文窗口 ${remote.contextWindow} tokens`
      : "上下文窗口未提供",
  );
  parts.push(remote.multimodal ? "支持图片输入" : "不含图片输入");
  parts.push(remote.showReasoning ? "已声明思考能力" : "未声明思考能力");
  if (remote.reasoningLevels.length) {
    parts.push(`可用思考档位 ${remote.reasoningLevels.join(" / ")}`);
  }
  if (!hasCapabilityMetadata(remote)) {
    parts.push("接口只返回 ID，能力按默认值处理");
  }
  return parts.join(" · ");
}

export function formatCount(total: number, selectedCount: number): string {
  return `共 ${total} 个 · 已选 ${selectedCount} 个`;
}

export function filterModels(
  models: RemoteModel[],
  query: string,
): RemoteModel[] {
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
    .map((remote) => {
      const added = state.known.has(remote.id);
      const idOnly = !hasCapabilityMetadata(remote);
      return {
        id: remote.id,
        name: `${remote.displayName || remote.id}${added ? " · 已添加" : ""}`,
        sub: added
          ? "已添加，不重复创建"
          : idOnly
            ? "仅返回 ID，能力按默认值处理"
            : remote.displayName
              ? remote.id
              : "接口模型名即显示名",
        hover: remoteHint(remote),
        badges: remoteBadges(remote),
        added,
        checked: !added && state.selected.has(remote.id),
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

/** 唯一的「全选」：当前供应商远程清单里全部未添加模型，跨分页且忽略搜索。 */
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
  models: RemoteModel[],
  selected: Set<string>,
): RemoteModel[] {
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

/** 已添加模型只按落盘顺序列出，不引入任何推荐排序。 */
export function addedModelRows(
  models: Model[],
  verified = true,
): AddedModelRow[] {
  return models.map((model) => {
    const badges: RemoteBadge[] = model.isDefault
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

/** 能力徽标来自落盘的模型字段：重拉不会改动它们，能力信息因此不依赖悬停。 */
function storedCapabilityBadges(model: Model): RemoteBadge[] {
  const badges: RemoteBadge[] = [];
  if (model.multimodal) {
    badges.push({ text: "图片", muted: false });
  }
  if (model.showReasoning) {
    badges.push({ text: "思考", muted: false });
  }
  return badges.length ? badges : [{ text: "仅 ID · 能力未知", muted: true }];
}
