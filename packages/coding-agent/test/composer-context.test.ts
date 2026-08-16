import { describe, expect, it, vi } from "vitest";
import {
  expandComposerContexts,
  type ComposerContextResolver,
} from "../src/modes/interactive/composer-context.ts";

describe("composer context references", () => {
  it("expands unique virtual references and leaves ordinary @files for file pinning", async () => {
    const resolve = vi.fn<ComposerContextResolver["resolve"]>(async (kind, argument) => ({
      text: `${kind}:${argument ?? "none"}`,
      ...(kind === "clipboard"
        ? { images: [{ type: "image", data: "aW1hZ2U=", mimeType: "image/png" }] }
        : {}),
    }));

    const result = await expandComposerContexts(
      "@diff inspect @src/index.ts with @clipboard and @diff",
      { resolve },
    );

    expect(result).toEqual({
      ok: true,
      text:
        '<context source="diff">\ndiff:none\n</context>\n' +
        '<context source="clipboard">\nclipboard:none\n</context>\n' +
        "inspect @src/index.ts with  and ",
      images: [{ type: "image", data: "aW1hZ2U=", mimeType: "image/png" }],
    });
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it("passes an indexed symbol query to the resolver", async () => {
    const resolve = vi.fn<ComposerContextResolver["resolve"]>(async () => ({ text: "source" }));

    const result = await expandComposerContexts("explain @symbol:InteractiveMode", { resolve });

    expect(resolve).toHaveBeenCalledWith("symbol", "InteractiveMode");
    expect(result).toMatchObject({
      ok: true,
      text: expect.stringContaining("query: InteractiveMode"),
    });
  });

  it("keeps the draft and reports a missing symbol query", async () => {
    const result = await expandComposerContexts("explain @symbol:", {
      resolve: async () => ({ text: "unused" }),
    });

    expect(result).toEqual({
      ok: false,
      errors: [{ reference: "@symbol:", message: "add a symbol name after @symbol:" }],
    });
  });
});
