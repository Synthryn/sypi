import { afterEach, expect, it } from "vitest";
import { mount, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

const call = (id: string, name: string, input: object) => ({
  id,
  name,
  input: JSON.stringify(input),
  output: "done",
  ok: true,
});

it("borders every card of a reply on all four sides on cells", async () => {
  const m = await mount(
    [call("r1", "read", { path: "a.txt" }), call("b1", "bash", { command: "ls" })],
    {},
    false,
    30,
    60,
  );
  const rows = m.view.frame().split("\n");
  expect(rows.filter((row) => /╭─+╮/u.test(row))).toHaveLength(2);
  expect(rows.filter((row) => /╰─+╯/u.test(row))).toHaveLength(2);
  for (const title of ["a.txt", "ls"]) {
    expect(rows.find((row) => row.includes(title))).toMatch(/^\s*│.*│\s*$/u);
  }
});
