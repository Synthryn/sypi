import { afterEach, describe, expect, it } from "vitest";
import { mount, rowWith, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

describe("edit cards", () => {
  it("draws an edit as a diff from old and new text, and from a plain replacement", async () => {
    const m = await mount([
      {
        id: "c1",
        name: "edit",
        input: JSON.stringify({
          path: "src/app.ts",
          oldText: "const a = 1;",
          newText: "const a = 2;",
        }),
        ok: true,
      },
      {
        id: "c2",
        name: "edit",
        input: JSON.stringify({
          path: "b.ts",
          expectedRevision: "sha256:x",
          replacement: "export {};\n",
        }),
        ok: true,
      },
    ]);
    expect(m.view.frame()).toContain("- const a = 1;");
    expect(m.view.frame()).toContain("+ const a = 2;");
    expect(m.view.frame()).toContain("+ export {};");
  });

  it("draws an edit side by side when the diff layout setting is split", async () => {
    const edit = {
      id: "c1",
      name: "edit",
      input: JSON.stringify({ path: "a.ts", oldText: "const a = 1;", newText: "const a = 2;" }),
      ok: true,
    };
    const m = await mount([edit], { tools: { diffMode: "split" } });
    expect(rowWith(m.view.frame(), "const a = 1;")).toContain("const a = 2;");
  });
});
