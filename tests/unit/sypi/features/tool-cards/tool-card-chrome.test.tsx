import { afterEach, describe, expect, it } from "vitest";
import { mount, rowWith, unmountCards } from "./harness.tsx";

afterEach(async () => {
  await unmountCards();
});

describe("tool card chrome", () => {
  it("shows inline +add -del counts on edit and write headers and stays ASCII-clean in ASCII mode", async () => {
    const m = await mount(
      [
        {
          id: "e1",
          name: "edit",
          input: JSON.stringify({
            path: "src/app.ts",
            diff: "-const old1 = 1;\n+const next1 = 2;\n+const next2 = 3;",
          }),
          output: "",
          ok: true,
        },
        {
          id: "w1",
          name: "write",
          input: JSON.stringify({ path: "src/new.ts", content: "a\nb\nc\n" }),
          output: "",
          ok: true,
        },
      ],
      { tools: { collapsedEdit: true, collapsedWrite: true }, appearance: { ascii: true } },
    );
    const frame = m.view.frame();
    const editRow = rowWith(frame, "src/app.ts");
    const writeRow = rowWith(frame, "src/new.ts");
    expect(editRow).toContain("+2");
    expect(editRow).toContain("-1");
    expect(writeRow).toContain("+3");
    expect(editRow).toContain(">");
    expect(editRow).toContain("+");
    expect(/[^\x20-\x7e]/u.test(editRow.replace(/[│┌┐└┘─]/gu, ""))).toBe(false);
  });

  it("marks each kind in strict ASCII with a glyph that means it, not a letter", async () => {
    const m = await mount(
      [
        {
          id: "r",
          name: "read",
          input: JSON.stringify({ path: "package.json" }),
          output: "{}",
          ok: true,
        },
        {
          id: "s",
          name: "grep",
          input: JSON.stringify({ pattern: "needle" }),
          output: "",
          ok: true,
        },
      ],
      { appearance: { ascii: true } },
    );
    const frame = m.view.frame();
    expect(rowWith(frame, "package.json")).toMatch(/# +read +package\.json/u);
    expect(rowWith(frame, "needle")).toMatch(/\? +search/u);
  });
});
