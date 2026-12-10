import { describe, expect, it } from "vitest";
import { textOf } from "../../../../helpers/edge-text.ts";
import { openPage } from "./editor-kit.ts";
import { mountProfiles } from "./harness.tsx";

describe("pressing a row of the profile editor", () => {
  it("leaves keys on the page's field: Enter acts on the pressed row, and never closes the sheet", async () => {
    const m = await mountProfiles();
    await openPage(m);
    // Only the pointer going down: the sheet has not seen a click yet, and keys already belong to the pressed row.
    await m.view.user.pointer({ target: m.view.getByText(textOf("Compaction")), action: "down" });
    await m.keys("{Enter}");
    expect(m.frame()).toMatch(/Compaction\s+auto/u);
    expect(m.frame()).toContain("Instructions");
    expect(m.frame()).not.toContain("TITLE=");
  });
});
