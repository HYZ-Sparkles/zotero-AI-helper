/**
 * 图片处理规则（spec §8，阈值写死、不设偏好项）：
 * 支持 PNG / JPEG / WebP，GIF 只取首帧转 PNG，拒绝 BMP / TIFF / HEIC；
 * 长边超 2048px 等比缩放，缩放后仍超 2 MB 转 JPEG 0.9，最终仍超 5 MB 拒绝；
 * 每条提问最多 8 张。
 */
export type ImageFormat =
  | "png"
  | "jpeg"
  | "webp"
  | "gif"
  | "bmp"
  | "tiff"
  | "heic"
  | "unknown";

export type SendMime = "image/png" | "image/jpeg" | "image/webp";

export const MAX_EDGE_PX = 2048;
export const REFORMAT_BYTES = 2 * 1024 * 1024;
export const MAX_SEND_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGES_PER_QUESTION = 8;
export const JPEG_QUALITY = 0.9;

const FORMAT_LABEL: Record<ImageFormat, string> = {
  png: "PNG",
  jpeg: "JPEG",
  webp: "WebP",
  gif: "GIF",
  bmp: "BMP",
  tiff: "TIFF",
  heic: "HEIC",
  unknown: "未知格式",
};

/** GIF 只取首帧，输出 PNG；其余保留原格式（缩放不改编码）。 */
const SEND_MIME: Partial<Record<ImageFormat, SendMime>> = {
  png: "image/png",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/png",
};

const HEIC_BRANDS = ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1"];

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const HEAD_BYTES = 32;

function startsWith(bytes: Uint8Array, offset: number, signature: number[]) {
  return signature.every((value, index) => bytes[offset + index] === value);
}

function brandAt(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    ...Array.from(bytes.slice(offset, offset + 4)),
  ).toLowerCase();
}

/** 按文件头识别格式：文件类型可能为空，扩展名也可能与实际内容不符。 */
export function sniffImageFormat(bytes: Uint8Array): ImageFormat {
  if (startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47])) {
    return "png";
  }
  if (startsWith(bytes, 0, [0xff, 0xd8, 0xff])) {
    return "jpeg";
  }
  if (startsWith(bytes, 0, [0x47, 0x49, 0x46, 0x38])) {
    return "gif";
  }
  if (
    startsWith(bytes, 0, [0x52, 0x49, 0x46, 0x46]) &&
    startsWith(bytes, 8, [0x57, 0x45, 0x42, 0x50])
  ) {
    return "webp";
  }
  if (startsWith(bytes, 0, [0x42, 0x4d])) {
    return "bmp";
  }
  if (
    startsWith(bytes, 0, [0x49, 0x49, 0x2a, 0x00]) ||
    startsWith(bytes, 0, [0x4d, 0x4d, 0x00, 0x2a])
  ) {
    return "tiff";
  }
  if (startsWith(bytes, 4, [0x66, 0x74, 0x79, 0x70])) {
    if (HEIC_BRANDS.includes(brandAt(bytes, 8))) {
      return "heic";
    }
  }
  return "unknown";
}

/** 受支持格式返回 null，被拒绝的格式返回给用户看的一行原因。 */
export function unsupportedNotice(format: ImageFormat): string | null {
  if (SEND_MIME[format]) {
    return null;
  }
  if (format === "unknown") {
    return "无法识别的图片格式，请改用 PNG / JPEG / WebP";
  }
  return `不支持 ${FORMAT_LABEL[format]} 图片，请改用 PNG / JPEG / WebP`;
}

/** 同一次输入可能有多条拒绝原因，去重后合成输入区的一行提示。 */
export function noticeText(notices: string[]): string | null {
  const unique = [...new Set(notices.filter((notice) => notice.length > 0))];
  return unique.length ? unique.join("；") : null;
}

export function tooManyNotice(): string {
  return `每条提问最多 ${MAX_IMAGES_PER_QUESTION} 张图片`;
}

export interface ImageGateInput {
  files: Blob[];
  multimodal: boolean;
  /** 输入区已选数量，用于精确计算剩余额度。 */
  acceptedCount: number;
}

export interface ImageGate {
  files: Blob[];
  notices: string[];
}

/** 输入层的第一道闸：非多模态模型直接拒图、格式与数量在解码前就拦下。 */
export async function gateImages(input: ImageGateInput): Promise<ImageGate> {
  const { files, acceptedCount } = input;
  if (!files.length) {
    return { files: [], notices: [] };
  }
  if (!input.multimodal) {
    return { files: [], notices: ["当前模型不支持图片，图片未添加"] };
  }
  const room = Math.max(0, MAX_IMAGES_PER_QUESTION - acceptedCount);
  const accepted: Blob[] = [];
  const notices: string[] = [];
  for (const file of files) {
    if (accepted.length >= room) {
      notices.push(tooManyNotice());
      break;
    }
    const head = new Uint8Array(
      await file.slice(0, HEAD_BYTES).arrayBuffer(),
    );
    const notice = unsupportedNotice(sniffImageFormat(head));
    if (notice) {
      notices.push(notice);
      continue;
    }
    accepted.push(file);
  }
  return { files: accepted, notices };
}

export interface PreparedImage {
  /** 实际发送的编码（GIF 首帧已转 PNG）。 */
  mimeType: SendMime;
  width: number;
  height: number;
  bytes: Uint8Array;
}

export type ImagePrep =
  | { ok: true; image: PreparedImage }
  | { ok: false; notice: string };

function scaledSize(width: number, height: number): {
  width: number;
  height: number;
} {
  const longest = Math.max(width, height);
  if (longest <= MAX_EDGE_PX) {
    return { width, height };
  }
  const ratio = MAX_EDGE_PX / longest;
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  };
}

function createCanvas(
  doc: Document,
  width: number,
  height: number,
): HTMLCanvasElement {
  const canvas = doc.createElementNS(XHTML_NS, "canvas") as HTMLCanvasElement;
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** gecko 类型把 HTMLCanvasElement.getContext 只声明到 nsISupports。 */
function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  return canvas.getContext("2d") as CanvasRenderingContext2D | null;
}

async function encode(
  canvas: HTMLCanvasElement,
  mimeType: SendMime,
): Promise<Uint8Array | null> {
  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, mimeType, JPEG_QUALITY);
  });
  return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
}

export interface PrepareOptions {
  /** 面板所在窗口，用来建 canvas / img 与对象 URL。 */
  win: Window;
}

/** Window 类型没有声明 URL；沙箱与窗口两种作用域下取同一个构造器。 */
function objectURLs(win: Window): typeof URL {
  return (win as unknown as { URL?: typeof URL }).URL ?? URL;
}

type DecodeResult =
  | { ok: true; canvas: HTMLCanvasElement; width: number; height: number }
  | { ok: false; notice: string };

/** 解码首帧并按长边上限等比缩放，得到后续编码用的画布。 */
async function decodeToCanvas(
  bytes: Uint8Array,
  mimeType: SendMime,
  win: Window,
): Promise<DecodeResult> {
  const doc = win.document;
  const urls = objectURLs(win);
  const image = doc.createElementNS(XHTML_NS, "img") as HTMLImageElement;
  const url = urls.createObjectURL(new Blob([bytes], { type: mimeType }));
  try {
    image.src = url;
    await image.decode();
    const size = scaledSize(image.naturalWidth, image.naturalHeight);
    if (!size.width || !size.height) {
      return { ok: false, notice: "图片读取失败，图片未添加" };
    }
    const canvas = createCanvas(doc, size.width, size.height);
    const context = context2d(canvas);
    if (!context) {
      return { ok: false, notice: "图片处理失败，图片未添加" };
    }
    context.drawImage(image, 0, 0, size.width, size.height);
    return { ok: true, canvas, width: size.width, height: size.height };
  } catch {
    return { ok: false, notice: "图片读取失败，图片未添加" };
  } finally {
    urls.revokeObjectURL(url);
  }
}

/** 解码 → 缩放 → 必要时转 JPEG → 超出 5 MB 拒绝；不改动磁盘，落盘与去重在 store。 */
export async function prepareImage(
  file: Blob,
  options: PrepareOptions,
): Promise<ImagePrep> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const format = sniffImageFormat(bytes);
  const mimeType = SEND_MIME[format];
  const unsupported = unsupportedNotice(format);
  if (!mimeType || unsupported) {
    return { ok: false, notice: unsupported ?? "图片未添加" };
  }

  const decoded = await decodeToCanvas(bytes, mimeType, options.win);
  if (!decoded.ok) {
    return decoded;
  }
  const { canvas, width, height } = decoded;

  let sentAs = mimeType;
  let encoded = await encode(canvas, mimeType);
  if (!encoded) {
    return { ok: false, notice: "图片处理失败，图片未添加" };
  }
  if (encoded.length > REFORMAT_BYTES && mimeType !== "image/jpeg") {
    const flattened = createCanvas(options.win.document, width, height);
    const flatContext = context2d(flattened);
    if (flatContext) {
      flatContext.fillStyle = "#ffffff";
      flatContext.fillRect(0, 0, width, height);
      flatContext.drawImage(canvas, 0, 0);
      const jpeg = await encode(flattened, "image/jpeg");
      if (jpeg && jpeg.length < encoded.length) {
        encoded = jpeg;
        sentAs = "image/jpeg";
      }
    }
  }
  if (encoded.length > MAX_SEND_BYTES) {
    return { ok: false, notice: "图片压缩后仍超过 5 MB，图片未添加" };
  }
  return {
    ok: true,
    image: { mimeType: sentAs, width, height, bytes: encoded },
  };
}

export interface ImageIntakeInput extends ImageGateInput {
  win: Window;
}

export interface ImageIntake {
  images: PreparedImage[];
  notices: string[];
}

/** 输入层的完整入口：闸门校验 + 逐张压缩，拒绝原因全部合成一行提示。 */
export async function intakeImages(
  input: ImageIntakeInput,
): Promise<ImageIntake> {
  const gate = await gateImages(input);
  const images: PreparedImage[] = [];
  const notices = [...gate.notices];
  for (const file of gate.files) {
    const prepared = await prepareImage(file, { win: input.win });
    if (prepared.ok) {
      images.push(prepared.image);
    } else {
      notices.push(prepared.notice);
    }
  }
  return { images, notices };
}
