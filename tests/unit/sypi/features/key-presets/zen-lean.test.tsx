import { describe, expect, it } from "vitest";
import { defaultCatalog } from "../../../../../apps/sypi/src/actions/defaults.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";

const catalog = (preset: string) => defaultCatalog(testConfig({ keys: { preset } }));

describe("the lean key preset", () => {
  it("binds expand, thinking and effort cycling to their existing actions", () => {
    const lean = catalog("lean");
    expect(lean.byKey("ctrl+o")?.id).toBe("tool.expandLast");
    expect(lean.byKey("ctrl+t")?.id).toBe("thinking.toggle");
    expect(lean.byKey("shift+tab")?.id).toBe("model.effortCycle");
    expect(lean.byKey("ctrl+alt+o")?.id).toBe("session.switch");
    expect(lean.byKey("ctrl+alt+t")?.id).toBe("theme.next");
    expect(lean.diagnostics).toEqual([]);
  });

  it("leaves the default keymap alone", () => {
    const base = catalog("default");
    expect(base.byKey("ctrl+o")?.id).toBe("session.switch");
    expect(base.byKey("ctrl+t")?.id).toBe("theme.next");
    expect(base.byKey("shift+tab")).toBeUndefined();
  });
});
