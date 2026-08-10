import { describe, expect, it, vi } from "vitest";
import {
  canonicalUploadKind,
  createUploadController,
  formatUploadBytes,
  uploadFileAccepted,
} from "./web/upload.js";

function file(name: string, type: string, size: number) {
  return { name, type, size };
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
      onChange: (change) => changes.push(change),
    });
    const result = await controller.select("files", [file("notes.md", "text/markdown", 32)]);
    expect(result).toMatchObject({
      ok: true,
      attachments: [{ name: "notes.md", mediaType: "text/markdown", data: "cGF5bG9hZA==" }],
    });
    expect(changes).toHaveLength(1);
    expect(controller.getAttachments()).toEqual(result.attachments);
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
        message: "upload: host attachment capability is disabled",
        kind: "warning",
      }),
    );
  });
});
