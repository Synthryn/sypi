import { describe, expect, it } from "vitest";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { headerParts } from "../../../../../apps/sypi/src/features/transcript/turn-header.tsx";

const meta = { at: 0, model: "demo-large", startedAt: 0, endedAt: 7000 };

describe("a turn's header on a narrow window", () => {
  const config = testConfig();
  it("leaves the model name out so the line does not wrap, and keeps it otherwise", () => {
    expect(headerParts(meta, "assistant", config, 0, false, false).facts).toContain("demo-large");
    const narrow = headerParts(meta, "assistant", config, 0, false, true).facts;
    expect(narrow).not.toContain("demo-large");
    expect(narrow.length).toBeGreaterThan(0);
  });
});
