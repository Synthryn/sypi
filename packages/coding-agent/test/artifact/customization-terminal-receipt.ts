import type { MotionLevel } from "../../src/core/tui/motion.ts";
import type { UiArtifactKind, UiViewport } from "./ui-harness.ts";

export type TerminalMatrixPath =
  | "truecolor"
  | "256color"
  | "16color"
  | "no-color"
  | "non-tty"
  | "tmux"
  | "ssh"
  | "redirected";

export interface TerminalMatrixCase {
  readonly path: TerminalMatrixPath;
  readonly environment: Readonly<Record<string, string>>;
  readonly interactive: boolean;
}

/** Deterministic capability cases; this is not a claim about an emulator run. */
export const CUSTOMIZATION_TERMINAL_MATRIX: readonly TerminalMatrixCase[] = [
  {
    path: "truecolor",
    environment: { COLORTERM: "truecolor", TERM: "xterm-256color" },
    interactive: true,
  },
  { path: "256color", environment: { COLORTERM: "", TERM: "xterm-256color" }, interactive: true },
  { path: "16color", environment: { COLORTERM: "", TERM: "xterm" }, interactive: true },
  { path: "no-color", environment: { NO_COLOR: "1", TERM: "xterm-256color" }, interactive: true },
  { path: "non-tty", environment: { TERM: "dumb" }, interactive: false },
  {
    path: "tmux",
    environment: { TERM: "screen-256color", TMUX: "/tmp/sypi,1,0" },
    interactive: true,
  },
  {
    path: "ssh",
    environment: { SSH_CONNECTION: "127.0.0.1 1 127.0.0.1 2", TERM: "xterm-256color" },
    interactive: true,
  },
  { path: "redirected", environment: { TERM: "dumb" }, interactive: false },
];

export interface CustomizationTerminalReceipt {
  readonly evidence: "deterministic-harness";
  readonly artifact: UiArtifactKind;
  readonly motion: MotionLevel;
  readonly terminal: TerminalMatrixPath;
  readonly viewport: UiViewport;
}

const COLUMNS = new Set([20, 80, 160]);
const ESC = "\x1b";

function fail(message: string): never {
  throw new Error(`customization terminal receipt: ${message}`);
}

/**
 * Build a local receipt only after a harness case has observed the terminal
 * bytes. Noninteractive paths must not leak control sequences into output.
 */
export function captureCustomizationTerminalReceipt(input: {
  readonly artifact: UiArtifactKind;
  readonly motion: MotionLevel;
  readonly terminal: TerminalMatrixCase;
  readonly terminalWrites: string;
  readonly viewport: UiViewport;
}): CustomizationTerminalReceipt {
  if (!COLUMNS.has(input.viewport.columns)) fail(`unsupported width ${input.viewport.columns}`);
  if (!Number.isInteger(input.viewport.rows) || input.viewport.rows < 1) {
    fail(`invalid height ${input.viewport.rows}`);
  }
  if (!input.terminal.interactive && input.terminalWrites.includes(ESC)) {
    fail(`${input.terminal.path} leaked an escape sequence`);
  }
  return {
    evidence: "deterministic-harness",
    artifact: input.artifact,
    motion: input.motion,
    terminal: input.terminal.path,
    viewport: input.viewport,
  };
}

/** Require exactly one truthful local receipt for every artifact/capability pair. */
export function assertCustomizationTerminalMatrix(
  receipts: readonly CustomizationTerminalReceipt[],
): void {
  const expected = new Set<string>();
  for (const artifact of ["source", "packed-npm", "compiled-binary"] as const) {
    for (const terminal of CUSTOMIZATION_TERMINAL_MATRIX)
      expected.add(`${artifact}:${terminal.path}`);
  }
  for (const receipt of receipts) {
    if (receipt.evidence !== "deterministic-harness") fail("has unsupported evidence kind");
    const key = `${receipt.artifact}:${receipt.terminal}`;
    if (!expected.delete(key)) fail(`unexpected or repeated ${key}`);
  }
  if (expected.size > 0) fail(`missing ${[...expected].join(", ")}`);
}
