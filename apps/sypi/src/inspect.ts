import { appendFileSync } from "node:fs";

/** One element with a `data-testid` in a committed frame (SyTUI's `SytuiFrameNode`). */
export interface InspectNode {
  readonly testId: string;
  readonly role: string | null;
  readonly name: string | null;
  readonly state: object | null;
  readonly bounds: {
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
  } | null;
  readonly focused: boolean;
  readonly hovered: boolean;
}

/** The slice of SyTUI's `SytuiFrameAccessibility` the inspect channel reads. */
export interface InspectFrame {
  readonly columns: number;
  readonly rows: number;
  readonly nodes: readonly InspectNode[];
}

/** One JSON line of the `SYPI_E2E_INSPECT` file: only nodes that carry a test id. */
export function inspectLine(seq: number, frame: InspectFrame): string {
  const focused = frame.nodes.find((node) => node.focused)?.testId ?? null;
  const nodes = frame.nodes.map((node) => ({
    testId: node.testId,
    role: node.role,
    name: node.name,
    bounds:
      node.bounds === null
        ? null
        : {
            col: node.bounds.column,
            row: node.bounds.row,
            width: node.bounds.width,
            height: node.bounds.height,
          },
    state: { ...node.state, focused: node.focused, hovered: node.hovered },
  }));
  return `${JSON.stringify({ seq, cols: frame.columns, rows: frame.rows, focused, nodes })}\n`;
}

/**
 * The per-frame observer that appends to `env.SYPI_E2E_INSPECT`, or undefined when the variable is
 * unset (the caller then subscribes to nothing and SyTUI does no per-frame work).
 */
export function inspectWriter(
  env: NodeJS.ProcessEnv,
  append: (path: string, line: string) => void = appendFileSync,
): ((frame: InspectFrame) => void) | undefined {
  const path = env["SYPI_E2E_INSPECT"];
  if (path === undefined || path === "") return undefined;
  let seq = 0;
  return (frame) => append(path, inspectLine(seq++, frame));
}
