import { afterEach, describe, expect, it } from "vitest";
import { mount, rowWith, unmountCards } from "./harness.tsx";

afterEach(async () => {
  await unmountCards();
});

describe("a card of something a provider's own agent did", () => {
  it("says on the card which agent ran an action it did by itself, and the label can be changed or hidden", async () => {
    const edit = {
      id: "c1",
      name: "edit",
      input: JSON.stringify({ path: "src/a.ts", executedBy: "Google Antigravity" }),
      output: "src/a.ts · +1 / -0 · collapsed diff",
      ok: true,
    };
    const plain = { id: "c2", name: "edit", input: "edit src/b.ts", output: "y", ok: true };
    const m = await mount([edit, plain]);
    expect(rowWith(m.view.frame(), "src/a.ts")).toContain("run by Google Antigravity");
    expect(rowWith(m.view.frame(), "src/b.ts")).not.toContain("run by");
    await unmountCards();
    const hidden = await mount([edit], { tools: { ranBy: "" } });
    expect(rowWith(hidden.view.frame(), "src/a.ts")).not.toContain("run by");
    await unmountCards();
    const renamed = await mount([edit], { tools: { ranBy: "via {agent}" } });
    expect(rowWith(renamed.view.frame(), "src/a.ts")).toContain("via Google Antigravity");
  });
});
