// e2e S2-8：真实 Zotero 里的图片压缩、图片区落盘与输入区粘贴 / 选图。
// 真实系统剪贴板与真 `ClipboardEvent` 由 `test/e2e/inputEvents.test.ts`「S2-8.1 真实剪贴板与粘贴」覆盖，
// 重启后图片恢复由 `test/e2e-restart/restart.test.ts`「S2-8.5 重启后图片恢复」覆盖；
// 系统文件选择对话框本身不打开（只断言按钮开的是支持多选的图片 `input`）。
import { addImageRefs } from "../../src/modules/conversation/service";
import type { ConversationDocument } from "../../src/modules/conversation/schema";
import {
  conversationFilePath,
  emptyConversationDocument,
  loadConversationDocument,
  writeConversationDocument,
} from "../../src/modules/conversation/store";
import {
  MAX_EDGE_PX,
  MAX_SEND_BYTES,
  intakeImages,
  prepareImage,
} from "../../src/modules/images/process";
import {
  imageFilePath,
  loadImageDataURL,
  loadImageRefs,
  registerImageReferences,
  releaseImageReferences,
  removeImageFiles,
  saveImage,
} from "../../src/modules/images/store";
import { createComposer } from "../../src/modules/ui/composer";
import { createImageChips } from "../../src/modules/ui/imageChips";
import type { ImageChip } from "../../src/modules/ui/state";

const XHTML_NS = "http://www.w3.org/1999/xhtml";
const GIF_1X1 = "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

function mainWindow(): Window {
  const win = Zotero.getMainWindow();
  if (!win) {
    throw new Error("主窗口不可用");
  }
  return win as Window;
}

function bytesOf(base64: string): Uint8Array {
  const binary = mainWindow().atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function imageFile(name: string, type = "image/png"): File {
  const win = mainWindow();
  return new win.File([new Uint8Array([1, 2, 3])], name, { type });
}

function fakeBytes(...values: number[]): Blob {
  return new Blob([new Uint8Array(values)]);
}

async function pngBlob(
  width: number,
  height: number,
  options: { noise?: boolean } = {},
): Promise<Blob> {
  const doc = mainWindow().document;
  const canvas = doc.createElementNS(XHTML_NS, "canvas") as HTMLCanvasElement;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d") as CanvasRenderingContext2D;
  if (!context) {
    throw new Error("canvas 2d 不可用");
  }
  if (options.noise) {
    const data = context.createImageData(width, height);
    let seed = 0x9e3779b9;
    for (let offset = 0; offset < data.data.length; offset += 4) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      seed >>>= 0;
      data.data[offset] = seed & 0xff;
      data.data[offset + 1] = (seed >>> 8) & 0xff;
      data.data[offset + 2] = (seed >>> 16) & 0xff;
      data.data[offset + 3] = 255;
    }
    context.putImageData(data, 0, 0);
  } else {
    context.fillStyle = "#2f5ec4";
    context.fillRect(0, 0, width, height);
  }
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error("PNG 编码失败"));
      }
    }, "image/png");
  });
}

describe("S2-8 图片处理与输入区", function () {
  describe("S2-8.3 图片压缩规则", function () {
    it("长边超过 2048px 时等比缩到 2048", async function () {
      const prepared = await prepareImage(await pngBlob(3000, 1200), {
        win: mainWindow(),
      });

      expect(prepared.ok).to.equal(true);
      if (!prepared.ok) {
        return;
      }
      expect(prepared.image.width).to.equal(MAX_EDGE_PX);
      expect(prepared.image.height).to.equal(
        Math.round((1200 * MAX_EDGE_PX) / 3000),
      );
      expect(prepared.image.mimeType).to.equal("image/png");
    });

    it("缩放后仍超过 2 MB 的图片转成 JPEG 质量 0.9", async function () {
      const prepared = await prepareImage(
        await pngBlob(MAX_EDGE_PX, 600, { noise: true }),
        { win: mainWindow() },
      );

      expect(prepared.ok).to.equal(true);
      if (!prepared.ok) {
        return;
      }
      expect(prepared.image.mimeType).to.equal("image/jpeg");
      expect(prepared.image.bytes.length).to.be.below(MAX_SEND_BYTES);
    });

    it("GIF 只取首帧并转成 PNG", async function () {
      const prepared = await prepareImage(
        new Blob([bytesOf(GIF_1X1)], { type: "image/gif" }),
        { win: mainWindow() },
      );

      expect(prepared.ok).to.equal(true);
      if (!prepared.ok) {
        return;
      }
      expect(prepared.image.mimeType).to.equal("image/png");
      expect(prepared.image.width).to.equal(1);
    });

    it("BMP / TIFF / HEIC 与无法识别的文件被拒绝并给出提示", async function () {
      const strict = { win: mainWindow() };
      const bmp = await prepareImage(fakeBytes(0x42, 0x4d, 0, 0, 0, 0), strict);
      const tiff = await prepareImage(
        fakeBytes(0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0),
        strict,
      );
      const heic = await prepareImage(
        fakeBytes(
          0,
          0,
          0,
          0x18,
          0x66,
          0x74,
          0x79,
          0x70,
          0x68,
          0x65,
          0x69,
          0x63,
        ),
        strict,
      );
      const text = await prepareImage(fakeBytes(1, 2, 3), strict);

      expect([bmp.ok, tiff.ok, heic.ok, text.ok]).to.deep.equal([
        false,
        false,
        false,
        false,
      ]);
      expect(bmp.ok ? "" : bmp.notice).to.contain("BMP");
      expect(tiff.ok ? "" : tiff.notice).to.contain("TIFF");
      expect(heic.ok ? "" : heic.notice).to.contain("HEIC");
      expect(text.ok ? "" : text.notice).to.contain("无法识别");
    });
  });

  describe("S2-8.2 输入区图片校验", function () {
    it("每条提问最多 8 张，超出部分被拒绝", async function () {
      const files = await Promise.all(
        Array.from({ length: 9 }, () => pngBlob(4, 4)),
      );
      const intake = await intakeImages({
        files,
        multimodal: true,
        acceptedCount: 0,
        win: mainWindow(),
      });

      expect(intake.images).to.have.length(8);
      expect(intake.notices.join(" ")).to.contain("8 张");
    });

    it("非多模态模型整批拒绝并给出一行提示", async function () {
      const intake = await intakeImages({
        files: [await pngBlob(4, 4), await pngBlob(4, 4)],
        multimodal: false,
        acceptedCount: 0,
        win: mainWindow(),
      });

      expect(intake.images).to.have.length(0);
      expect(intake.notices).to.deep.equal(["当前模型不支持图片，图片未添加"]);
    });
  });

  describe("S2-8.5 图片区落盘与引用计数", function () {
    const savedHashes: string[] = [];
    const createdKeys: string[] = [];

    afterEach(async function () {
      await removeImageFiles(savedHashes.splice(0));
      for (const key of createdKeys.splice(0)) {
        await IOUtils.remove(conversationFilePath(key), { ignoreAbsent: true });
      }
    });

    async function preparedImage() {
      const prepared = await prepareImage(await pngBlob(8, 8), {
        win: mainWindow(),
      });
      expect(prepared.ok).to.equal(true);
      return prepared.ok ? prepared.image : null;
    }

    it("同一份内容只落一个文件，按内容 hash 命名", async function () {
      const image = await preparedImage();
      if (!image) {
        return;
      }

      const first = await saveImage(image);
      const second = await saveImage(image);
      savedHashes.push(first.hash);

      expect(second.hash).to.equal(first.hash);
      expect(first.hash).to.match(/^[0-9a-f]{32}$/);
      expect(await IOUtils.exists(imageFilePath(first.hash))).to.equal(true);
    });

    it("落盘的对话只存引用，重新读回后仍能还原发送用的 data URL", async function () {
      const image = await preparedImage();
      if (!image) {
        return;
      }
      const entry = await saveImage(image);
      savedHashes.push(entry.hash);

      const key = "IMG00001";
      createdKeys.push(key);
      const added = addImageRefs({
        document: emptyConversationDocument(Zotero.Libraries.userLibraryID),
        entries: [entry],
      });
      const document: ConversationDocument = {
        ...added.document,
        activeConversationId: "conversation-1",
      };
      await writeConversationDocument(key, document);

      const reloaded = await loadConversationDocument(key);
      expect(reloaded.status).to.equal("loaded");
      const restored = reloaded.document as ConversationDocument;
      expect(restored.images?.[entry.hash]).to.include({
        mimeType: entry.mimeType,
        referenceCount: 1,
        byteLength: entry.byteLength,
      });

      const dataURL = await loadImageDataURL(restored, entry.hash);
      expect(dataURL).to.contain(`data:${entry.mimeType};base64,`);
      const refs = await loadImageRefs(restored, added.hashes);
      expect(refs).to.deep.equal([{ hash: entry.hash, dataURL }]);
    });

    it("引用归零的图片被移出文档并可删除文件", async function () {
      const image = await preparedImage();
      if (!image) {
        return;
      }
      const entry = await saveImage(image);
      const registered = registerImageReferences(
        emptyConversationDocument(Zotero.Libraries.userLibraryID),
        [entry],
      );
      const released = releaseImageReferences(registered, [entry.hash]);
      await removeImageFiles(released.orphaned);

      expect(released.document.images?.[entry.hash]).to.equal(undefined);
      expect(released.orphaned).to.deep.equal([entry.hash]);
      expect(await IOUtils.exists(imageFilePath(entry.hash))).to.equal(false);
    });
  });

  describe("S2-8.1 输入区粘贴与选图", function () {
    function mountComposer(onFiles: (files: File[]) => void): HTMLElement {
      const doc = mainWindow().document;
      const root = doc.createElementNS(XHTML_NS, "div") as HTMLElement;
      doc.documentElement!.append(root);
      createComposer(root, {
        onDraft: () => {},
        onSend: () => {},
        onStop: () => {},
        addImageFiles: onFiles,
        removeImage: () => {},
        imageThumbnail: async () => null,
      });
      return root;
    }

    function pasteEvent(files: File[]): Event {
      const win = mainWindow();
      const event = new win.Event("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(event, "clipboardData", { value: { files } });
      return event;
    }

    it("粘贴图片时交给输入层的图片流程，纯文本粘贴不触发", function () {
      const received: File[][] = [];
      const root = mountComposer((files) => received.push(files));
      const textarea = root.querySelector(
        ".zah-textarea",
      ) as HTMLTextAreaElement;
      expect(textarea).to.exist;

      textarea.dispatchEvent(pasteEvent([imageFile("a.png")]));
      textarea.dispatchEvent(pasteEvent([]));
      root.remove();

      expect(received).to.have.length(1);
      expect(received[0][0].name).to.equal("a.png");
    });

    it("图片按钮打开支持多选的图片文件选择器", function () {
      const received: File[][] = [];
      const root = mountComposer((files) => received.push(files));
      const button = root.querySelector(".zah-image-button") as HTMLElement;
      const input = root.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;

      const win = mainWindow();
      expect(button).to.exist;
      expect(input.accept).to.equal("image/*");
      expect(input.multiple).to.equal(true);

      Object.defineProperty(input, "files", {
        value: [imageFile("b.png")],
      });
      input.dispatchEvent(new win.Event("change"));
      root.remove();

      expect(received).to.have.length(1);
      expect(received[0][0].name).to.equal("b.png");
    });
  });

  describe("S2-8.4 图片 chip 与未发送遮罩", function () {
    function chip(hash: string, sent: boolean): ImageChip {
      return { hash, byteLength: 1024, sent };
    }

    it("可发送的图片不显示遮罩，被剥落的图片显示遮罩与一行提示", function () {
      const win = mainWindow();
      const root = win.document.createElementNS(XHTML_NS, "div") as HTMLElement;
      win.document.documentElement!.append(root);
      const removed: string[] = [];
      const render = createImageChips(root, {
        thumbnail: async () => "data:image/png;base64,AAAA",
        onRemove: (hash) => removed.push(hash),
      });

      render([chip("hash-a", true)]);
      const mask = root.querySelector(".zah-image-mask") as HTMLElement;
      const hint = root.querySelector(".zah-image-hint") as HTMLElement;
      expect(root.querySelectorAll(".zah-image-chip")).to.have.length(1);
      expect(mask.hidden).to.equal(true);
      expect(hint.hidden).to.equal(true);

      render([chip("hash-a", false), chip("hash-b", false)]);
      expect(root.querySelectorAll(".zah-image-chip")).to.have.length(2);
      expect(mask.hidden).to.equal(false);
      expect(mask.textContent).to.equal("未发送");
      expect(hint.hidden).to.equal(false);
      expect(hint.textContent).to.equal("当前模型不支持图片，2 张图片未发送");

      root
        .querySelector(".zah-image-remove")
        ?.dispatchEvent(new win.Event("click"));
      expect(removed).to.deep.equal(["hash-a"]);

      render([]);
      expect(root.hidden).to.equal(true);
      root.remove();
    });
  });
});
