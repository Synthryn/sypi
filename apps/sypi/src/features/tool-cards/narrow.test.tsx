import { afterEach, describe, expect, it } from "vitest";
import { mount, rowWith, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

describe("a tool card on a phone", () => {
  it("keeps a long tool name, its time and its status on one row", async () => {
    const name = "reader-formats-archive-list-everything";
    const t = await mount(
      [{ id: "a", name, input: "{}", output: "ok", ok: true }],
      {},
      false,
      24,
      40,
    );
    const row = rowWith(t.view.frame(), "reader-formats");
    expect(row).toContain("…");
    expect(row).toContain("\u2713");
  });
});
