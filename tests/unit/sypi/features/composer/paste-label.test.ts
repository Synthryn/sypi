import { describe, expect, it } from "vitest";
import { pasteLabel } from "../../../../../apps/sypi/src/features/composer/model.ts";
import type { ComposerConfig } from "../../../../../apps/sypi/src/config/schema.ts";

describe("pasteLabel", () => {
  it("groups the character count as the locale does", () => {
    const config = { pasteLabel: "{chars}", locale: "de-DE" } as ComposerConfig;
    expect(pasteLabel("x".repeat(1234), config)).toBe("1.234");
  });
});
