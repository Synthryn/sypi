import { afterEach, expect, it } from "vitest";
import { mount, toggle, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

type Mounted = Awaited<ReturnType<typeof mount>>;

const COLUMNS = 60;
const ROWS = 24;
const GREEN = "\\u001b[32m";
const PLAIN = "\\u001b[0m";
const command = (name: string) =>
  JSON.stringify({ executable: `/usr/bin/${name}`, argv: ["all"], cwd: "." });

const cells = ({ view }: Mounted) =>
  Array.from({ length: ROWS }, (_, row) =>
    Array.from({ length: COLUMNS }, (__, column) => view.cellAt(column, row)),
  );

/** The text of the cells a drag from one spot to the other changed the ground of, row by row. */
async function marked(m: Mounted, from: string, to: string): Promise<string> {
  const lines = m.view.frame().split("\n");
  const start = lines.findIndex((line) => line.includes(from));
  const end = lines.findIndex((line) => line.includes(to));
  const before = cells(m);
  await m.view.user.pointer({
    column: lines[start]?.indexOf(from) ?? -1,
    row: start,
    action: "drag",
    to: { column: (lines[end]?.indexOf(to) ?? -1) + to.length - 1, row: end },
  });
  await m.settle();
  return cells(m)
    .map((line, row) =>
      line
        .filter((cell, column) => cell?.background !== before[row]?.[column]?.background)
        .map((cell) => cell?.text ?? "")
        .join("")
        .trimEnd(),
    )
    .filter((line) => line !== "")
    .join("\n");
}

it("selects coloured output, its secrets as masked as they are drawn", async () => {
  const secret = "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
  const output = `${GREEN}first${PLAIN} line\ntoken ${secret}\n${GREEN}last${PLAIN} line`;
  const m = await mount(
    [{ id: "c1", name: "command", input: command("make"), output, ok: true, exitCode: 0 }],
    {},
    false,
    ROWS,
    COLUMNS,
  );
  if (!m.view.frame().includes("first line")) await toggle(m, /make all/u);
  const text = await marked(m, "first line", "last line");
  expect(text).toContain("first line");
  expect(text).toContain("token ");
  expect(text).toContain("last line");
  expect(text).not.toContain(secret.slice(4, 20));
});

it("leaves the output of a closed card out of a selection that goes over it", async () => {
  const run = (id: string, name: string, text: string) => ({
    id,
    name: "command",
    input: command(name),
    output: `${GREEN}${text}${PLAIN}`,
    ok: true,
    exitCode: 0,
  });
  const m = await mount(
    [
      run("c1", "one", "shown above"),
      run("c2", "two", "hidden words"),
      run("c3", "six", "shown below"),
    ],
    {},
    false,
    ROWS,
    COLUMNS,
  );
  for (const [name, text, open] of [
    ["one", "shown above", true],
    ["two", "hidden words", false],
    ["six", "shown below", true],
  ] as const)
    if (m.view.frame().includes(text) !== open) await toggle(m, new RegExp(`${name} all`, "u"));
  expect(m.view.frame()).not.toContain("hidden words");
  const text = await marked(m, "shown above", "shown below");
  expect(text).toContain("shown above");
  expect(text).toContain("shown below");
  expect(text).not.toContain("hidden words");
});
