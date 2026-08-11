import { Check } from "typebox/value";
import { describe, expect, it, vi } from "vitest";
import { MessageRequestSchema } from "./src/protocol.ts";
import {
  canonicalUploadKind,
  createUploadController,
  formatUploadBytes,
  uploadFileAccepted,
} from "./web/upload.js";

function file(name: string, type: string, size: number) {
  return { name, type, size };
}

type Listener = (event: unknown) => void;

class FakeElement {
  readonly children: FakeElement[] = [];
  readonly dataset: Record<string, string> = {};
  readonly listeners = new Map<string, Set<Listener>>();
  readonly attributes = new Map<string, string>();
  parentNode: FakeElement | undefined;
  className = "";
  textContent = "";
  hidden = false;
  disabled = false;
  multiple = false;
  type = "";
  accept = "";
  src = "";
  value = "";

  readonly tagName: string;
  private readonly owner?: { activeElement?: FakeElement };

  constructor(tagName: string, owner?: { activeElement?: FakeElement }) {
    this.tagName = tagName;
    this.owner = owner;
  }

  focus(): void {
    if (this.owner) this.owner.activeElement = this;
  }

  addEventListener(name: string, handler: Listener): void {
    const handlers = this.listeners.get(name) ?? new Set<Listener>();
    handlers.add(handler);
    this.listeners.set(name, handlers);
  }

  removeEventListener(name: string, handler: Listener): void {
    this.listeners.get(name)?.delete(handler);
  }

  append(...nodes: unknown[]): void {
    for (const node of nodes) {
      if (!(node instanceof FakeElement)) continue;
      node.parentNode = this;
      this.children.push(node);
    }
  }

  replaceChildren(...nodes: unknown[]): void {
    for (const child of this.children) child.parentNode = undefined;
    this.children.length = 0;
    this.append(...nodes);
  }

  removeChild(child: FakeElement): void {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    child.parentNode = undefined;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  getAttribute(name: string): string | undefined {
    return this.attributes.get(name);
  }

  querySelectorAll(selector: string): FakeElement[] {
    const matches: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (selectorMatches(child, selector)) matches.push(child);
        visit(child);
      }
    };
    visit(this);
    return matches;
  }

  querySelector(selector: string): FakeElement | undefined {
    return this.querySelectorAll(selector)[0];
  }

  closest(selector: string): FakeElement | undefined {
    if (selectorMatches(this, selector)) return this;
    for (let parent = this.parentNode; parent; parent = parent.parentNode) {
      if (selectorMatches(parent, selector)) return parent;
    }
    return undefined;
  }

  click(): void {
    for (const handler of this.listeners.get("click") ?? []) handler({ target: this });
  }

  dispatchEvent(event: { type?: string }): boolean {
    for (const handler of this.listeners.get(event.type ?? "") ?? []) handler(event);
    return true;
  }
}

function selectorMatches(element: FakeElement, selector: string): boolean {
  if (selector === "[data-upload-action]") return element.dataset.uploadAction !== undefined;
  if (selector === "[data-upload-id]") return element.dataset.uploadId !== undefined;
  if (selector === "[data-upload-remove]") return element.dataset.uploadRemove !== undefined;
  if (selector === "[data-upload-retry]") return element.dataset.uploadRetry !== undefined;
  const input = /^\[data-upload-input="([^"]+)"\]$/u.exec(selector);
  if (input) return input[1] === element.dataset.uploadInput;
  return selector.startsWith(".") && element.className.split(" ").includes(selector.slice(1));
}

class FakeCanvas extends FakeElement {
  constructor(owner?: { activeElement?: FakeElement }) {
    super("canvas", owner);
  }

  getContext(): { drawImage: () => void } {
    return { drawImage: () => undefined };
  }

  toBlob(callback: (blob: { readonly size: number }) => void): void {
    callback({ size: 1 });
  }
}

class FakeDocument {
  activeElement: FakeElement | undefined;

  createElement(tag: string): FakeElement {
    return tag === "canvas" ? new FakeCanvas(this) : new FakeElement(tag, this);
  }
}

class FakeImage {
  naturalWidth = 1_600;
  naturalHeight = 1_200;
  private source = "";
  private readonly listeners = new Map<string, Set<() => void>>();

  get src(): string {
    return this.source;
  }

  set src(value: string) {
    this.source = value;
    for (const listener of this.listeners.get("load") ?? []) listener();
  }

  addEventListener(name: string, handler: () => void): void {
    const handlers = this.listeners.get(name) ?? new Set<() => void>();
    handlers.add(handler);
    this.listeners.set(name, handlers);
  }
}

class ImmediateFileReader {
  result: unknown = "data:image/jpeg;base64,YQ==";
  error: unknown;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  addEventListener(name: string, handler: (event: unknown) => void): void {
    const handlers = this.listeners.get(name) ?? new Set<(event: unknown) => void>();
    handlers.add(handler);
    this.listeners.set(name, handlers);
  }

  readAsDataURL(): void {
    for (const listener of this.listeners.get("load") ?? []) listener({});
  }

  abort(): void {
    for (const listener of this.listeners.get("abort") ?? []) listener({});
  }
}

class PendingFileReader {
  static latest: PendingFileReader | undefined;
  result: unknown = "data:text/plain;base64,YQ==";
  error: unknown;
  aborted = false;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor() {
    PendingFileReader.latest = this;
  }

  addEventListener(name: string, handler: (event: unknown) => void): void {
    const handlers = this.listeners.get(name) ?? new Set<(event: unknown) => void>();
    handlers.add(handler);
    this.listeners.set(name, handlers);
  }

  readAsDataURL(): void {}

  abort(): void {
    this.aborted = true;
    for (const listener of this.listeners.get("abort") ?? []) listener({});
  }
}

describe("remote upload controller", () => {
  it("normalizes picker kinds and keeps accepted types explicit", () => {
    expect(canonicalUploadKind("photos")).toBe("photo");
    expect(canonicalUploadKind("files")).toBe("file");
    expect(canonicalUploadKind("unknown")).toBeUndefined();
    expect(uploadFileAccepted(file("note.md", "text/markdown", 12), "file")).toBe(true);
    expect(uploadFileAccepted(file("photo.jpg", "image/jpeg", 12), "photo")).toBe(true);
    expect(uploadFileAccepted(file("note.exe", "application/octet-stream", 12), "file")).toBe(
      false,
    );
    expect(formatUploadBytes(1_200_000)).toBe("1.2 MB");
  });

  it("returns backend-shaped payloads only through the host callback", async () => {
    const changes: unknown[] = [];
    const controller = createUploadController({
      available: true,
      readFile: async (source, report) => {
        report(0.5);
        return { name: source.name, mediaType: source.type, data: "cGF5bG9hZA==" };
      },
      onChange: (change) => {
        changes.push(change);
      },
    });
    const result = await controller.select("files", [file("notes.md", "text/markdown", 32)]);
    expect(result).toMatchObject({
      ok: true,
      attachments: [{ name: "notes.md", mediaType: "text/markdown", data: "cGF5bG9hZA==" }],
    });
    expect(changes).toHaveLength(1);
    expect(controller.getAttachments()).toEqual(result.attachments);
    controller.clear();
    expect(controller.restore(result.attachments)).toBe(true);
    expect(controller.getAttachments()).toEqual(result.attachments);
    expect(changes.at(-1)).toMatchObject({ reason: "restored" });
    expect(
      Check(MessageRequestSchema, {
        content: "",
        attachments: result.attachments,
        idempotencyKey: "upload-contract-1",
      }),
    ).toBe(true);
  });

  it("rejects malformed payload data and bounds protocol limits", async () => {
    const controller = createUploadController({
      available: true,
      limits: { maxCount: 20, maxEncodedBytes: 2_000_000 },
      readFile: async (source) => ({
        name: `/private/secret/${source.name}`,
        mediaType: source.type,
        data: "not-base64",
      }),
    });
    expect(controller.getState().limits).toMatchObject({
      maxCount: 4,
      maxEncodedBytes: 1_500_000,
    });
    const result = await controller.select("files", [file("notes.md", "text/markdown", 32)]);
    expect(result).toMatchObject({ ok: false, reason: "read" });
    expect(controller.getState().items[0]).toMatchObject({
      name: "notes.md",
      status: "error",
      error: "upload: attachment data is not valid base64",
    });
    expect(JSON.stringify(controller.getAttachments())).not.toContain("/private/secret");
  });

  it("converts unsupported mobile image formats before sending them", async () => {
    const revoked: string[] = [];
    const created: string[] = [];
    let sequence = 0;
    const controller = createUploadController({
      available: true,
      document: new FakeDocument(),
      imageConstructor: FakeImage,
      fileReader: ImmediateFileReader,
      url: {
        createObjectURL: () => {
          const value = `blob:upload-${++sequence}`;
          created.push(value);
          return value;
        },
        revokeObjectURL: (value) => revoked.push(value),
      },
    });
    const result = await controller.select("photos", [file("camera.heic", "image/heic", 20)]);
    expect(result).toMatchObject({
      ok: true,
      attachments: [{ name: "camera.jpg", mediaType: "image/jpeg", data: "YQ==" }],
    });
    expect(revoked).toContain(created[1]);
    controller.destroy();
    expect(revoked).toContain(created[0]);
  });

  it("bounds count, input size, and type without pretending rejected files uploaded", async () => {
    const controller = createUploadController({
      available: true,
      limits: { maxCount: 2, maxInputBytes: 100 },
      readFile: async (source) => ({
        name: source.name,
        mediaType: source.type,
        data: "YQ==",
      }),
    });
    const result = await controller.select("file", [
      file("too-big.txt", "text/plain", 101),
      file("bad.bin", "application/octet-stream", 20),
      file("ok.txt", "text/plain", 20),
    ]);
    expect(result.ok).toBe(true);
    expect(result.rejected).toEqual([
      {
        name: "too-big.txt",
        reason: "upload: too-big.txt exceeds the 100 B input limit",
      },
      { name: "bad.bin", reason: "upload: bad.bin is not an accepted file" },
    ]);
    expect(controller.getState().items).toHaveLength(1);
    expect(controller.getState().items[0]?.status).toBe("ready");
    const count = await controller.select("file", [
      file("one.txt", "text/plain", 20),
      file("two.txt", "text/plain", 20),
    ]);
    expect(count.rejected).toEqual([
      { name: "two.txt", reason: "upload: 2 attachments is the limit" },
    ]);
  });

  it("reports read failures and can retry the same item", async () => {
    let attempts = 0;
    const controller = createUploadController({
      available: true,
      limits: { maxCount: 1 },
      readFile: async (source) => {
        attempts += 1;
        if (attempts === 1) throw new Error("upload: temporary read failure");
        return { name: source.name, mediaType: source.type, data: "YQ==" };
      },
    });
    const first = await controller.select("photos", [file("photo.png", "image/png", 20)]);
    expect(first).toMatchObject({ ok: false, reason: "read" });
    const failed = controller.getState().items[0];
    expect(failed).toMatchObject({ status: "error", error: "upload: temporary read failure" });
    const retried = await controller.retry(failed?.id);
    expect(retried).toMatchObject({ ok: true, attachments: [{ name: "photo.png" }] });
    expect(controller.getState().items).toHaveLength(1);
    expect(controller.getState().items[0]?.status).toBe("ready");
  });

  it("revokes every thumbnail URL when an item is removed or destroyed", async () => {
    const revoked: string[] = [];
    let sequence = 0;
    const url = {
      createObjectURL: vi.fn<() => string>(() => `blob:test-${++sequence}`),
      revokeObjectURL: vi.fn<(value: string) => void>((value: string) => revoked.push(value)),
    };
    const controller = createUploadController({
      available: true,
      url,
      readFile: async (source) => ({ name: source.name, mediaType: source.type, data: "YQ==" }),
    });
    await controller.select("photos", [
      file("one.png", "image/png", 20),
      file("two.png", "image/png", 20),
    ]);
    const items = controller.getState().items;
    expect(items.map((item) => item.previewUrl)).toEqual(["blob:test-1", "blob:test-2"]);
    expect(controller.remove(items[0]?.id)).toBe(true);
    controller.destroy();
    expect(revoked).toEqual(["blob:test-1", "blob:test-2"]);
  });

  it("keeps valid thumbnails and replaces broken previews with a photo fallback", async () => {
    const revoked: string[] = [];
    let sequence = 0;
    const controller = createUploadController({
      available: true,
      document: new FakeDocument(),
      url: {
        createObjectURL: () => `blob:preview-${++sequence}`,
        revokeObjectURL: (value) => revoked.push(value),
      },
      readFile: async (source) => ({ name: source.name, mediaType: source.type, data: "YQ==" }),
    });
    const target = new FakeElement("div");
    controller.mount(target);
    await controller.select("photos", [file("photo.png", "image/png", 20)]);

    const root = target.children[0];
    const list = root?.children.find((child) => child.className === "sypi-upload-list");
    expect(list?.children[0]?.children[0]?.children[0]).toMatchObject({
      className: "sypi-upload-thumb",
      src: "blob:preview-1",
    });

    const image = list?.children[0]?.children[0]?.children[0];
    image?.dispatchEvent({ type: "error" });

    const fallback = list?.children[0]?.children[0]?.children[0];
    expect(fallback).toMatchObject({ className: "sypi-upload-mark", textContent: "PHOTO" });
    expect(fallback?.getAttribute("aria-hidden")).toBe("true");
    expect(revoked).toEqual(["blob:preview-1"]);
    expect(controller.getState().items[0]).toMatchObject({ status: "ready" });
    expect(controller.getAttachments()).toHaveLength(1);
  });

  it("returns a visible unavailable result instead of opening a fake picker", async () => {
    const status = vi.fn<(value: { message: string; kind: string }) => void>();
    const controller = createUploadController({
      available: { attachments: false, reason: "upload: host attachment capability is disabled" },
      onStatus: status,
    });
    expect(controller.open("camera")).toMatchObject({ ok: false, reason: "unavailable" });
    await expect(
      controller.select("photos", [file("photo.png", "image/png", 20)]),
    ).resolves.toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(status).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Attachments are unavailable",
        kind: "warning",
      }),
    );
  });

  it("keeps native attachment failures out of visible status and item copy", async () => {
    const documentValue = new FakeDocument();
    const status = vi.fn<(value: { message: string; kind: string }) => void>();
    const controller = createUploadController({
      available: true,
      document: documentValue,
      onStatus: status,
      readFile: async () => {
        throw new Error("upload: file reader leaked /Users/dev/private/secret");
      },
    });
    const target = documentValue.createElement("div");
    controller.mount(target);

    await controller.select("files", [file("notes.md", "text/markdown", 32)]);

    expect(status).toHaveBeenLastCalledWith(
      expect.objectContaining({ message: "Attachment could not be prepared", kind: "error" }),
    );
    expect(controller.getState().items[0]?.error).toContain("<path>");
    expect(target.querySelector(".sypi-upload-error")?.textContent).toBe(
      "Attachment could not be prepared",
    );
    expect(target.querySelector(".sypi-upload-error")?.textContent).not.toContain("/Users");
  });

  it("keeps camera capture semantics explicit and touch-safe", () => {
    const controller = createUploadController({ available: true, document: new FakeDocument() });
    const target = new FakeElement("div");
    controller.mount(target);
    const root = target.children[0];
    const photo = root?.querySelector('[data-upload-input="photo"]');
    const camera = root?.querySelector('[data-upload-input="camera"]');
    const files = root?.querySelector('[data-upload-input="file"]');
    expect(photo).toMatchObject({ accept: "image/*", multiple: true });
    expect(camera).toMatchObject({ accept: "image/*", multiple: false });
    expect(camera?.getAttribute("capture")).toBe("environment");
    expect(files).toMatchObject({ multiple: true });
    expect(root?.querySelectorAll("[data-upload-action]")).toHaveLength(3);
    controller.unmount();
  });

  it("restores the supplied focus target when removing the focused attachment", async () => {
    const documentValue = new FakeDocument();
    const focusTarget = documentValue.createElement("textarea");
    const controller = createUploadController({
      available: true,
      document: documentValue,
      focusTarget: () => focusTarget,
      readFile: async (source) => ({ name: source.name, mediaType: source.type, data: "YQ==" }),
    });
    const target = documentValue.createElement("div");
    controller.mount(target);
    await controller.select("photos", [file("photo.png", "image/png", 20)]);
    const item = controller.getState().items[0];
    const remove = target.querySelector("[data-upload-remove]");
    if (item === undefined || remove === undefined) throw new Error("attachment controls missing");
    remove.focus();

    expect(controller.remove(item.id)).toBe(true);
    expect(documentValue.activeElement).toBe(focusTarget);
  });

  it("does not emit a late ready change after pending work is cleared or unmounted", async () => {
    let finish: ((value: { name: string; mediaType: string; data: string }) => void) | undefined;
    const changes: string[] = [];
    const controller = createUploadController({
      available: true,
      readFile: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
      onChange: (change) => {
        changes.push(change.reason);
      },
    });
    const pending = controller.select("files", [file("notes.md", "text/markdown", 32)]);
    controller.clear();
    finish?.({ name: "notes.md", mediaType: "text/markdown", data: "YQ==" });
    await pending;
    await Promise.resolve();
    expect(changes).toEqual(["cleared"]);

    const pendingAfterDestroy = controller.select("files", [file("later.md", "text/markdown", 32)]);
    const lateFinish = finish;
    controller.destroy();
    lateFinish?.({ name: "later.md", mediaType: "text/markdown", data: "YQ==" });
    await pendingAfterDestroy;
    await Promise.resolve();
    expect(changes).toEqual(["cleared", "cleared"]);
    expect(controller.getState().items).toHaveLength(0);

    let finishAfterUnmount:
      | ((value: { name: string; mediaType: string; data: string }) => void)
      | undefined;
    const unmountChanges: string[] = [];
    const unmountController = createUploadController({
      available: true,
      readFile: () =>
        new Promise((resolve) => {
          finishAfterUnmount = resolve;
        }),
      onChange: (change) => {
        unmountChanges.push(change.reason);
      },
    });
    const pendingAfterUnmount = unmountController.select("files", [
      file("unmounted.md", "text/markdown", 32),
    ]);
    unmountController.unmount();
    finishAfterUnmount?.({ name: "unmounted.md", mediaType: "text/markdown", data: "YQ==" });
    await pendingAfterUnmount;
    expect(unmountChanges).toEqual([]);
    expect(unmountController.getState().items[0]).toMatchObject({
      name: "unmounted.md",
      status: "error",
      error: "upload: preparation was interrupted; retry attachment",
    });
  });

  it("aborts a browser reader when a pending item is removed", async () => {
    const changes: string[] = [];
    const controller = createUploadController({
      available: true,
      fileReader: PendingFileReader,
      onChange: (change) => {
        changes.push(change.reason);
      },
    });
    const pending = controller.select("files", [file("notes.md", "text/markdown", 32)]);
    const item = controller.getState().items[0];
    expect(PendingFileReader.latest).toBeDefined();
    expect(controller.remove(item?.id)).toBe(true);
    expect(PendingFileReader.latest?.aborted).toBe(true);
    await pending;
    expect(changes).toEqual(["removed"]);
    expect(controller.getAttachments()).toEqual([]);
  });
});
