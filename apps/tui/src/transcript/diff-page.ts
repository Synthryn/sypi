import type { DiffLine, DiffLineKind } from "sytui/ui";
import { diffLineWindow } from "./diff-layout.ts";

/** Project a patch-coordinate window before SyTUI's bounded input admission. */
export function diffPage(
  lines: readonly string[],
  offset: number,
  size: number,
  left: number,
  columns: number,
): DiffLine[] {
  const rows: DiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let oldRemaining = 0;
  let newRemaining = 0;
  for (let index = 0; index < Math.min(lines.length, offset + size); index++) {
    const line = lines[index];
    if (line === undefined) break;
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line);
    let kind: DiffLineKind = "meta";
    let before: number | undefined;
    let after: number | undefined;
    if (hunk) {
      kind = "hunk";
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[3]);
      oldRemaining = hunk[2] === undefined ? 1 : Number(hunk[2]);
      newRemaining = hunk[4] === undefined ? 1 : Number(hunk[4]);
    } else if (oldRemaining > 0 || newRemaining > 0) {
      if (line.startsWith("-") && oldRemaining > 0) {
        kind = "removed";
        before = oldLine++;
        oldRemaining--;
      } else if (line.startsWith("+") && newRemaining > 0) {
        kind = "added";
        after = newLine++;
        newRemaining--;
      } else if (line.startsWith(" ") && oldRemaining > 0 && newRemaining > 0) {
        kind = "context";
        before = oldLine++;
        after = newLine++;
        oldRemaining--;
        newRemaining--;
      }
    }
    if (index < offset) continue;
    const source = kind === "added" || kind === "removed" || kind === "context";
    const content = source
      ? diffLineWindow(` ${line.slice(1)}`, left, columns).slice(1)
      : diffLineWindow(line, left, columns);
    rows.push({
      id: index,
      kind,
      content,
      ...(source ? { spans: [{ kind: "equal" as const, text: content }] } : {}),
      ...(before === undefined ? {} : { oldLine: before }),
      ...(after === undefined ? {} : { newLine: after }),
    });
  }
  return rows;
}
