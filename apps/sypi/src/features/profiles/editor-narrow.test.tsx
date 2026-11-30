import { describe, expect, it } from "vitest";
import { mountProfiles, testAdmin } from "./harness.tsx";

describe("profile editor rows on a phone", () => {
  it("gives a row's value the room its label does not need", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 40 });
    await m.actions.run("profile.pick");
    await m.settle();
    await new Promise((done) => setTimeout(done, 20));
    await m.settle();
    const rows = m.frame().split("\n");
    // The label column is at most 55% of the window, in columns: a value is not cut to "next-req…" and
    // rows that differ in a few last letters keep them.
    expect(rows.find((row) => row.includes("Compact at"))).toMatch(/next-request/u);
    expect(rows.find((row) => row.includes("Summary prompt"))).toMatch(/Create a \w+/u);
    expect(rows.some((row) => row.includes("Read .cursor/rules"))).toBe(true);
  });
});
