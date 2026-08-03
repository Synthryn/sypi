import { describe, expect, it } from "vitest";
import { UI_ARTIFACT_KINDS } from "./ui-harness.ts";
import {
  assertCustomizationTerminalMatrix,
  captureCustomizationTerminalReceipt,
  CUSTOMIZATION_TERMINAL_MATRIX,
} from "./customization-terminal-receipt.ts";

describe("customization terminal receipts", () => {
  it("covers source, packed, and binary artifacts across truthful local terminal capabilities", () => {
    const receipts = UI_ARTIFACT_KINDS.flatMap((artifact) =>
      CUSTOMIZATION_TERMINAL_MATRIX.map((terminal) =>
        captureCustomizationTerminalReceipt({
          artifact,
          motion: "none",
          terminal,
          terminalWrites: terminal.interactive ? "\x1b[?1049hsettings" : "settings",
          viewport: { columns: 80, rows: 24 },
        }),
      ),
    );

    assertCustomizationTerminalMatrix(receipts);
    expect(receipts).toHaveLength(24);
    expect(receipts.every((receipt) => receipt.evidence === "deterministic-harness")).toBe(true);
  });

  it("rejects unsupported geometry and escape leakage in fallback output", () => {
    const redirected = CUSTOMIZATION_TERMINAL_MATRIX.find(
      (terminal) => terminal.path === "redirected",
    );
    if (redirected === undefined) throw new Error("redirected terminal case missing");
    expect(() =>
      captureCustomizationTerminalReceipt({
        artifact: "source",
        motion: "reduced",
        terminal: redirected,
        terminalWrites: "\x1b[?1049h",
        viewport: { columns: 80, rows: 24 },
      }),
    ).toThrow("redirected leaked an escape sequence");
    expect(() =>
      captureCustomizationTerminalReceipt({
        artifact: "source",
        motion: "reduced",
        terminal: redirected,
        terminalWrites: "settings",
        viewport: { columns: 40, rows: 24 },
      }),
    ).toThrow("unsupported width 40");
  });

  it("rejects incomplete receipts instead of passing a partial terminal matrix", () => {
    const terminal = CUSTOMIZATION_TERMINAL_MATRIX[0];
    if (terminal === undefined) throw new Error("terminal case missing");
    const receipt = captureCustomizationTerminalReceipt({
      artifact: "source",
      motion: "full",
      terminal,
      terminalWrites: "\x1b[?1049hsettings",
      viewport: { columns: 20, rows: 8 },
    });
    expect(() => assertCustomizationTerminalMatrix([receipt])).toThrow(/missing/u);
  });
});
