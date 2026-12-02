import { expect, it } from "vitest";
import { inspectLine, inspectWriter } from "../../../apps/sypi/src/inspect.ts";

const node = (testId: string, focused = false) => ({
  testId,
  role: "button",
  name: "Send",
  state: { disabled: false },
  bounds: { column: 3, row: 4, width: 5, height: 1 },
  focused,
  hovered: false,
});

it("writes one line per frame with bounds, state and the focused test id", () => {
  const line = inspectLine(2, {
    columns: 80,
    rows: 24,
    nodes: [node("composer-send", true), { ...node("gone"), bounds: null }],
  });
  expect(line.endsWith("\n")).toBe(true);
  expect(line.trimEnd()).not.toContain("\n");
  expect(JSON.parse(line)).toEqual({
    seq: 2,
    cols: 80,
    rows: 24,
    focused: "composer-send",
    nodes: [
      {
        testId: "composer-send",
        role: "button",
        name: "Send",
        bounds: { col: 3, row: 4, width: 5, height: 1 },
        state: { disabled: false, focused: true, hovered: false },
      },
      {
        testId: "gone",
        role: "button",
        name: "Send",
        bounds: null,
        state: { disabled: false, focused: false, hovered: false },
      },
    ],
  });
});

it("is absent without the variable and counts frames with it", () => {
  expect(inspectWriter({})).toBeUndefined();
  const lines: string[] = [];
  const write = inspectWriter({ SYPI_E2E_INSPECT: "/x" }, (_path, line) => lines.push(line));
  write?.({ columns: 1, rows: 1, nodes: [] });
  write?.({ columns: 1, rows: 1, nodes: [] });
  expect(lines.map((line) => JSON.parse(line).seq)).toEqual([0, 1]);
});
