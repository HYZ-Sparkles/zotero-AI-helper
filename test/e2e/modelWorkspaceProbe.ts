// 模型工作区 e2e 的共享装置：把 mountModelWorkspace 直接挂到主窗口的探针 DOM，
// HTTP 走注入的 transport 以便逐条断言请求体。同目录非 `*.test.ts` 文件不会自成一组用例。
import type { Transport } from "../../src/modules/pipeline/transport";
import {
  createModel,
  createProfile,
  emptyProfilesDocument,
  setDefaultModel,
  upsertModel,
  upsertProfile,
} from "../../src/modules/profiles/schema";
import type { ProfilesDocument } from "../../src/modules/profiles/schema";
import { encryptKey } from "../../src/modules/profiles/secrets";
import {
  writeLastProfileId,
  writeProfiles,
} from "../../src/modules/profiles/store";
import type { SavedRevisions } from "../../src/modules/prefs/savedConfig";
import {
  FETCH_MODELS_BUTTON_ID,
  MODEL_TEST_STATUS_ID,
  MODEL_VIEW_ADDED_ID,
  MODEL_VIEW_LIST_ID,
  mountModelWorkspace,
} from "../../src/modules/prefs/modelWorkspace";
import type {
  ModelWorkspaceHandle,
  ModelWorkspaceHost,
} from "../../src/modules/prefs/modelWorkspace";
import { until } from "./harness";

const TEST_KEY = "sk-seam2-seam2-test-key";
const BASE_URL = "http://127.0.0.1:8787/v1";
const XHTML_NS = "http://www.w3.org/1999/xhtml";

export interface RecordedRequest {
  url: string;
  body: any;
}

export function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** 按按钮文案完全相等匹配：「取消」与「取消更换」同页共存。 */
export function exactButton(root: ParentNode, text: string): HTMLButtonElement {
  const found = Array.from<HTMLButtonElement>(
    root.querySelectorAll("button"),
  ).find((button) => (button.textContent ?? "").trim() === text);
  expect(found, `缺少「${text}」按钮`).to.not.equal(undefined);
  return found!;
}

/** 已添加行的操作只按 data-action 找：图标按钮没有文案。 */
export function rowAction(row: ParentNode, action: string): HTMLButtonElement {
  const found = row.querySelector<HTMLButtonElement>(
    `[data-action="${action}"]`,
  );
  expect(found, `缺少 data-action="${action}" 按钮`).to.not.equal(null);
  return found!;
}

export function rowActions(row: ParentNode): string[] {
  return Array.from<HTMLButtonElement>(
    row.querySelectorAll(".zah-model-added-actions button"),
  ).map((button) => button.dataset.action ?? "");
}

export function optionValues(select: HTMLSelectElement): string[] {
  return (Array.from(select.options) as HTMLOptionElement[]).map(
    (option) => option.value,
  );
}

export interface WorkspaceTransportOptions {
  /** 用例自己的请求记录数组：用例之间会被重新赋值，所以每次现取。 */
  requests: () => RecordedRequest[];
  /** 当前 `/models` 要返回的清单。 */
  payload: () => unknown;
  /** `/chat/completions` 的应答，缺省回一次成功的非流式结果。 */
  chat?: (body: any) => Response;
}

export function workspaceTransport(
  options: WorkspaceTransportOptions,
): Transport {
  const chat = options.chat ?? (() => jsonResponse(chatCompletion()));
  return async (url, init) => {
    const body =
      typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    options.requests().push({ url, body });
    if (url.endsWith("/models")) {
      return jsonResponse(options.payload());
    }
    if (url.endsWith("/chat/completions")) {
      return chat(body);
    }
    return new Response("not found", { status: 404 });
  };
}

function chatCompletion(): unknown {
  return {
    id: "chatcmpl-model-workspace",
    object: "chat.completion",
    model: "probe-model",
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: "OK" },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
  };
}

export interface ModelWorkspaceProbe {
  host: HTMLElement;
  slot: HTMLElement;
  status: HTMLElement;
  workspace: ModelWorkspaceHandle;
  rows(): HTMLElement[];
  addedRows(): HTMLElement[];
  checkboxes(): HTMLInputElement[];
  count(): string;
  fetchStatus(): HTMLElement | null;
  fetchButton(): HTMLButtonElement | null;
  click(id: string): void;
  showView(view: "added" | "add"): void;
  remove(): void;
}

export interface ModelWorkspaceProbeOptions {
  hostId: string;
  transport: Transport;
  profileId: () => string;
  document: () => ProfilesDocument;
  revisions: SavedRevisions;
  onDocumentChanged: (next: ProfilesDocument, profileId: string) => void;
  creating?: () => boolean;
  dirty?: () => boolean;
  now?: () => number;
  profileEditDirty?: () => boolean;
  resolveProfileEdit?: () => Promise<boolean>;
  detailLog?: boolean[];
}

export function mountModelWorkspaceProbe(
  win: any,
  options: ModelWorkspaceProbeOptions,
): ModelWorkspaceProbe {
  const doc: Document = win.document;
  const host = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
  host.id = options.hostId;
  const slot = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
  slot.id = "zah-models-slot";
  const status = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
  status.id = MODEL_TEST_STATUS_ID;
  status.className = "zah-pref-status";
  status.setAttribute("role", "status");
  host.append(slot, status);
  doc.documentElement!.append(host);

  const workspaceHost: ModelWorkspaceHost = {
    profileId: options.profileId,
    creating: options.creating ?? (() => false),
    document: options.document,
    profileEditDirty: options.profileEditDirty,
    resolveProfileEdit: options.resolveProfileEdit,
    dirty: options.dirty ?? (() => false),
    revisions: options.revisions,
    onDocumentChanged: options.onDocumentChanged,
    onDetailChanged: (open) => options.detailLog?.push(open),
    transport: options.transport,
    now: options.now,
  };
  const workspace = mountModelWorkspace(win as Window, workspaceHost);
  const viewButton = (id: string) =>
    doc.getElementById(id) as HTMLButtonElement | null;

  return {
    host,
    slot,
    status,
    workspace,
    rows: () =>
      Array.from(slot.querySelectorAll<HTMLElement>(".zah-model-row")),
    addedRows: () =>
      Array.from(slot.querySelectorAll<HTMLElement>(".zah-model-added-row")),
    checkboxes: () =>
      Array.from(
        slot.querySelectorAll<HTMLInputElement>(
          "#zah-model-items input[type=checkbox]",
        ),
      ),
    count: () =>
      slot.querySelector(".zah-model-count")?.textContent?.trim() ?? "",
    fetchStatus: () =>
      slot.querySelector<HTMLElement>(".zah-model-fetch-status"),
    fetchButton: () =>
      slot.querySelector<HTMLButtonElement>(`#${FETCH_MODELS_BUTTON_ID}`),
    click: (id: string) => {
      const button = doc.getElementById(id) as HTMLButtonElement | null;
      expect(button, `缺少按钮 ${id}`).to.not.equal(null);
      button!.click();
    },
    showView: (view: "added" | "add") => {
      const id = view === "added" ? MODEL_VIEW_ADDED_ID : MODEL_VIEW_LIST_ID;
      expect(viewButton(id), `缺少视图切换按钮 ${id}`).to.not.equal(null);
      viewButton(id)!.click();
    },
    remove: () => {
      workspace.dispose();
      host.remove();
    },
  };
}

/** 拉取按钮从「正在拉取…」回到常态即一次拉取结束，成功与失败都等到这一刻。 */
export async function fetchOnce(
  probe: ModelWorkspaceProbe,
  message = "拉取反馈",
): Promise<void> {
  probe.status.textContent = "";
  probe.click(FETCH_MODELS_BUTTON_ID);
  await until(
    () => probe.fetchButton()?.textContent?.trim() !== "正在拉取…",
    message,
  );
}

export function reasoningField(probe: ModelWorkspaceProbe): HTMLElement {
  const fields = Array.from<HTMLElement>(
    probe.slot.querySelectorAll(".zah-model-detail .zah-pref-field"),
  );
  const found = fields.find(
    (item) =>
      item.querySelector(".zah-pref-label > span")?.textContent === "思考强度",
  );
  expect(found, "编辑页没有思考强度字段").to.not.equal(undefined);
  return found!;
}

export interface SeedModel {
  modelName: string;
  levels: readonly string[];
  effort?: string;
  manual?: boolean;
}

/** 写入一份只含指定模型的供应商配置，并让它成为「上次使用」的配置。 */
export async function seedWorkspaceProfile(
  name: string,
  models: SeedModel[],
): Promise<{ profileId: string; document: ProfilesDocument }> {
  const profile = createProfile({
    name,
    baseURL: BASE_URL,
    keyCipher: (await encryptKey(TEST_KEY)).keyCipher,
  });
  let next = upsertProfile(emptyProfilesDocument(), profile);
  for (const item of models) {
    const model = createModel({
      modelName: item.modelName,
      multimodal: false,
    });
    model.reasoningLevels = [...item.levels];
    if (item.effort) {
      model.reasoningEffort = item.effort;
    }
    if (item.manual) {
      model.manualReasoningEffort = true;
    }
    next = upsertModel(next, profile.id, model);
    next = setDefaultModel(next, profile.id, model.id);
  }
  await writeProfiles(next);
  writeLastProfileId(profile.id);
  return { profileId: profile.id, document: next };
}
