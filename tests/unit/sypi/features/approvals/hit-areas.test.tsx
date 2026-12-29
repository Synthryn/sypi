import { describe, expect, it } from "vitest";
import { mount } from "./harness.tsx";

const LEFT = /[\u2590\ue0b6]/u;
const RIGHT = /[\u258c\ue0b4]/u;
/** A button's outermost painted cells: both ends of its label row and its edge rows above and below. */
function paintedCells(
  frame: readonly string[][],
  label: string,
  size: "compact" | "regular",
): { column: number; row: number }[] {
  const row = frame.findIndex((line) => line.join("").includes(label));
  if (size === "regular") {
    // A regular button is a fill with no caps: its label and the padding row on each side of it.
    const column = (frame[row] ?? []).join("").indexOf(label);
    return [-1, 0, 1].map((edge) => ({ column, row: row + edge }));
  }
  const line = frame[row] ?? [];
  const start = line.join("").indexOf(label);
  let left = start;
  while (left > 0 && !LEFT.test(line[left] ?? "")) left -= 1;
  let right = start + label.length;
  while (right < line.length - 1 && !RIGHT.test(line[right] ?? "")) right += 1;
  expect([LEFT.test(line[left] ?? ""), RIGHT.test(line[right] ?? "")], label).toEqual([true, true]);
  const middle = Math.floor((left + right) / 2);
  const cells = [left, middle, right].map((column) => ({ column, row }));
  for (const edge of [row - 1, row + 1])
    if (/[\u2584\u2580]/u.test(frame[edge]?.[middle] ?? ""))
      cells.push({ column: middle, row: edge });
  return cells;
}

describe("approval dock hit areas", () => {
  // A click lands on the button whose cells it hits, edges and caps included: the buttons sit one
  // cell apart, so a hit area off by a cell answers with the neighbour.
  for (const buttonSize of ["compact", "regular"] as const)
    it(`a click on any painted cell of a ${buttonSize} button answers with that button`, async () => {
      // Past `responsive.compactBelowRows`, so the dock keeps the size asked for.
      const t = await mount({ ui: { buttonSize } }, 30);
      try {
        await t.ask("a1");
        const frame = t.view
          .frame()
          .split("\n")
          .map((line) => Array.from(line));
        for (const [label, choice] of [
          ["Allow once", "once"],
          ["Deny", "deny"],
        ] as const) {
          const cells = paintedCells(frame, label, buttonSize);
          expect(cells.length).toBeGreaterThan(0);
          for (const cell of cells) {
            const before = t.control.answers.length;
            await t.view.user.pointer(cell);
            expect(
              t.control.answers.slice(before),
              `${label} at ${cell.column},${cell.row}`,
            ).toEqual([["a1", choice]]);
          }
        }
      } finally {
        await t.view.unmount();
      }
    });
});
