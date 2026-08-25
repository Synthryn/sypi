/**
 * Tests for the pre-decode input size gate (HIGH-007: image decode bomb).
 *
 * Deliberately mock-free: relative-path vi.mock is unreliable in this worktree
 * (see footer-data-provider/tools-manager-resolution), so these assert real
 * behavior through the actual photon pipeline.
 */

import { describe, expect, it } from "vitest";
import type { ExtensionContext } from "../src/core/extensions/types.ts";
import { createReadToolDefinition } from "../src/core/tools/read.ts";
import { MAX_INPUT_BYTES, resizeImageInProcess } from "../src/utils/image-resize-core.ts";

const TINY_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

describe("image decode bomb gate", () => {
  it("rejects inputs larger than MAX_INPUT_BYTES", async () => {
    const oversized = new Uint8Array(MAX_INPUT_BYTES + 1);

    const result = await resizeImageInProcess(oversized, "image/png");

    expect(result).toBeNull();
  });

  it("accepts inputs within MAX_INPUT_BYTES", async () => {
    const result = await resizeImageInProcess(Buffer.from(TINY_PNG, "base64"), "image/png", {
      maxWidth: 100,
      maxHeight: 100,
      maxBytes: 1024 * 1024,
    });

    expect(result).not.toBeNull();
  });

  it("read tool omits oversized image files without processing", async () => {
    const tool = createReadToolDefinition("/tmp", {
      operations: {
        readFile: async () => Buffer.alloc(MAX_INPUT_BYTES + 1),
        access: async () => undefined,
        detectImageMimeType: async () => "image/png",
      },
    });

    const result = await tool.execute(
      "test-read-image",
      { path: "oversized.png" },
      undefined,
      undefined,
      {} as ExtensionContext,
    );

    expect(result.content).toHaveLength(1);
    expect(result.content[0].type).toBe("text");
    const text = (result.content[0] as { type: "text"; text: string }).text;
    expect(text).toContain("Image omitted");
    expect(text).toContain("50.0MB");
  });
});
