import assert from "node:assert";
import { describe, it } from "node:test";
import { type Component, TUI } from "../src/tui.ts";
import { acceptsPointer } from "../src/input-authority.ts";

import { VirtualTerminal } from "./virtual-terminal.ts";

class StaticOverlay implements Component {
  private lines: string[];
  requestedWidth?: number;

  constructor(lines: string[], requestedWidth?: number) {
    this.lines = lines;
    this.requestedWidth = requestedWidth;
  }

  render(width: number): string[] {
    // Store the width we were asked to render at for verification
    this.requestedWidth = width;
    return this.lines;
  }

  setLines(lines: string[]): void {
    this.lines = lines;
  }

  invalidate(): void {}
}

class EmptyContent implements Component {
  render(): string[] {
    return [];
  }
  invalidate(): void {}
}

class RecordingTerminal extends VirtualTerminal {
  private writes: string[] = [];
  override write(data: string): void {
    this.writes.push(data);
    super.write(data);
  }
  written(): string {
    return this.writes.join("");
  }
}

class SafeRecordingTerminal extends RecordingTerminal {
  override get supportsAlternateScreen(): boolean {
    return false;
  }
}

async function renderAndFlush(tui: TUI, terminal: VirtualTerminal): Promise<void> {
  tui.requestRender(true);
  await new Promise<void>((resolve) => process.nextTick(resolve));
  await terminal.waitForRender();
}

void describe("TUI overlay options", () => {
  void describe("fullscreen lifecycle", () => {
    void it("isolates a fullscreen destination and restores the normal screen", async () => {
      const terminal = new RecordingTerminal(80, 24);
      const tui = new TUI(terminal);
      const base = new StaticOverlay(["NORMAL"]);
      tui.addChild(base);
      tui.start();
      await terminal.waitForRender();
      const handle = tui.showOverlay(new StaticOverlay(["FULLSCREEN"]), { fullscreen: true });
      await renderAndFlush(tui, terminal);
      assert.ok(
        terminal.getViewport().some((line) => line.includes("FULLSCREEN")),
        "fullscreen destination should replace the app frame",
      );
      assert.ok(terminal.written().includes("\x1b[?1049h"));
      handle.hide();
      await renderAndFlush(tui, terminal);
      assert.ok(terminal.getViewport()[0]?.includes("NORMAL"));
      assert.ok(terminal.written().includes("\x1b[?1049l"));
      tui.stop();
    });

    void it("composes a nested modal above a fullscreen destination", async () => {
      const terminal = new RecordingTerminal(80, 24);
      const tui = new TUI(terminal);
      tui.addChild(new EmptyContent());
      tui.start();
      await terminal.waitForRender();

      const board = new StaticOverlay(["BOARD"]);
      const boardHandle = tui.showOverlay(board, { fullscreen: true });
      await renderAndFlush(tui, terminal);

      const modal = new StaticOverlay(["MODAL"]);
      const modalHandle = tui.showOverlay(modal, {
        anchor: "center",
        width: 12,
        dimBackground: true,
      });
      await renderAndFlush(tui, terminal);

      assert.ok(terminal.getViewport().some((line) => line.includes("BOARD")));
      assert.ok(terminal.getViewport().some((line) => line.includes("MODAL")));
      assert.strictEqual(tui.getFocus(), modal);

      modalHandle.hide();
      await renderAndFlush(tui, terminal);
      assert.strictEqual(tui.getFocus(), board);
      boardHandle.hide();
      tui.stop();
    });

    void it("keeps shift-click out of application pointer handling", () => {
      const event = {
        type: "pointer" as const,
        action: "press" as const,
        button: 0,
        rawButton: 4,
        column: 0,
        row: 0,
        data: "",
      };
      assert.strictEqual(acceptsPointer("full", event), false);
    });

    void it("falls back in-place when alternate screen is unavailable", async () => {
      const terminal = new SafeRecordingTerminal(20, 10);
      const tui = new TUI(terminal);
      tui.addChild(new EmptyContent());
      tui.showOverlay(new StaticOverlay(["SAFE VIEW"]), { fullscreen: true });
      tui.start();
      await renderAndFlush(tui, terminal);
      assert.ok(
        terminal.getViewport().some((line) => line.includes("SAFE VIEW")),
        "fullscreen destination should render in place when alternate screen is unavailable",
      );
      assert.ok(!terminal.written().includes("\x1b[?1049h"));
      tui.stop();
    });

    void it("vertically centers short fullscreen content in a tall terminal", async () => {
      const terminal = new RecordingTerminal(40, 10);
      const tui = new TUI(terminal);
      tui.addChild(new EmptyContent());
      tui.start();
      await terminal.waitForRender();
      tui.showOverlay(new StaticOverlay(["S0", "S1", "S2", "S3"]), { fullscreen: true });
      await renderAndFlush(tui, terminal);
      const viewport = terminal.getViewport();
      // 4 content rows in a 10-row terminal sit centered at rows 3..6, so
      // a tall terminal cannot read the destination as a 1/3-height window.
      assert.strictEqual(viewport[2], "");
      assert.ok(
        viewport[3]?.includes("S0"),
        `expected S0 at row 3, got ${JSON.stringify(viewport)}`,
      );
      assert.ok(
        viewport[6]?.includes("S3"),
        `expected S3 at row 6, got ${JSON.stringify(viewport)}`,
      );
      assert.strictEqual(viewport[7], "");
      tui.stop();
    });

    void it("repaints only changed rows while navigating fullscreen content", async () => {
      const terminal = new RecordingTerminal(40, 10);
      const tui = new TUI(terminal);
      const board = new StaticOverlay(["row 0", "row 1", "row 2"]);
      tui.addChild(new EmptyContent());
      tui.start();
      await terminal.waitForRender();
      tui.showOverlay(board, { fullscreen: true });
      await renderAndFlush(tui, terminal);

      const previousBytes = terminal.written().length;
      board.setLines(["row 0", "row 1 selected", "row 2"]);
      tui.requestRender();
      await terminal.waitForRender();

      const repaint = terminal.written().slice(previousBytes);
      assert.ok(repaint.includes("row 1 selected"));
      assert.ok(repaint.includes("\x1b[2K"));
      assert.ok(!repaint.includes("\x1b[2J"));
      tui.stop();
    });

    void it("dismisses an inspectable fullscreen overlay with Escape and restores focus", async () => {
      const terminal = new RecordingTerminal(40, 10);
      const tui = new TUI(terminal);
      const base = new StaticOverlay(["NORMAL"]);
      tui.addChild(base);
      tui.setFocus(base);
      // The inspector owns literal Escape even if the app remaps its normal
      // interrupt key.
      tui.setCancelKeyMatcher((data) => data === "x");
      tui.start();
      await terminal.waitForRender();

      tui.showOverlay(new StaticOverlay(["DETAIL"]), {
        fullscreen: true,
        dismissOnEscape: true,
      });
      await renderAndFlush(tui, terminal);
      assert.ok(terminal.getViewport().some((line) => line.includes("DETAIL")));
      assert.ok(terminal.getViewport().some((line) => line.includes("esc back")));

      terminal.sendInput("\x1b");
      await renderAndFlush(tui, terminal);

      assert.strictEqual(tui.getFocus(), base);
      assert.ok(terminal.getViewport()[0]?.includes("NORMAL"));
      tui.stop();
    });

    void it("dismisses a fullscreen overlay by clicking its visible back hint", async () => {
      const terminal = new RecordingTerminal(40, 10);
      const tui = new TUI(terminal);
      const base = new StaticOverlay(["NORMAL"]);
      tui.addChild(base);
      tui.setFocus(base);
      tui.start();
      await terminal.waitForRender();

      tui.showOverlay(new StaticOverlay(["DETAIL"]), {
        fullscreen: true,
        dismissOnEscape: true,
        pointerPolicy: "full",
      });
      await renderAndFlush(tui, terminal);
      const hintRow = terminal.getViewport().findIndex((line) => line.includes("esc back"));
      assert.notStrictEqual(hintRow, -1);

      terminal.sendInput(`\x1b[<0;1;${hintRow + 1}M`);
      terminal.sendInput(`\x1b[<0;1;${hintRow + 1}m`);
      await terminal.waitForRender();

      assert.strictEqual(tui.getFocus(), base);
      assert.strictEqual(tui.hasOverlay(), false);
      assert.ok(terminal.getViewport()[0]?.includes("NORMAL"));
      tui.stop();
    });

    void it("dismisses the exact fullscreen entry beneath a later non-capturing overlay", async () => {
      const terminal = new RecordingTerminal(40, 10);
      const tui = new TUI(terminal);
      const base = new StaticOverlay(["NORMAL"]);
      tui.addChild(base);
      tui.setFocus(base);
      tui.setCancelKeyMatcher((data) => data === "x");
      tui.start();
      await terminal.waitForRender();

      tui.showOverlay(new StaticOverlay(["DETAIL"]), {
        fullscreen: true,
        dismissOnEscape: true,
      });
      tui.showOverlay(new StaticOverlay(["STATUS"]), { nonCapturing: true });
      await renderAndFlush(tui, terminal);

      terminal.sendInput("\x1b");
      await renderAndFlush(tui, terminal);

      assert.strictEqual(tui.hasOverlay(), true);
      assert.strictEqual(tui.getFocus(), base);
      assert.ok(terminal.getViewport().some((line) => line.includes("NORMAL")));
      tui.stop();
    });

    void it("applies the line painter background to fullscreen overlay rows", async () => {
      const terminal = new RecordingTerminal(40, 10);
      const tui = new TUI(terminal);
      tui.addChild(new EmptyContent());
      tui.setLinePainter((line, width) => `\x1b[41m${line.padEnd(width)}\x1b[49m`);
      tui.start();
      await terminal.waitForRender();
      tui.showOverlay(new StaticOverlay(["FULLSCREEN"]), { fullscreen: true });
      await renderAndFlush(tui, terminal);
      const written = terminal.written();
      const altStart = written.indexOf("\x1b[?1049h");
      assert.ok(altStart !== -1, "fullscreen should enter the alternate screen");
      // Only the alternate-screen buffer belongs to the fullscreen destination
      // (the pre-fullscreen frame render is also painted when a painter is set).
      const fullscreenBuffer = written.slice(altStart);
      const rows = fullscreenBuffer.split("\r\n");
      const contentRow = rows.find((row) => row.includes("FULLSCREEN"));
      assert.ok(
        contentRow?.includes("\x1b[41m") && contentRow?.includes("\x1b[49m"),
        `fullscreen content row should carry the painted background, got ${JSON.stringify(
          contentRow,
        )}`,
      );
      assert.ok(
        fullscreenBuffer.includes(`\x1b[41m${" ".repeat(40)}\x1b[49m`),
        "fullscreen padding rows should carry the painted background",
      );
      tui.stop();
    });

    void it("dims the application frame when a modal requests it", async () => {
      const terminal = new RecordingTerminal(40, 10);
      const tui = new TUI(terminal);
      tui.addChild(new StaticOverlay(["BASE CONTENT"]));
      tui.start();
      await terminal.waitForRender();
      tui.showOverlay(new StaticOverlay(["DIALOG"]), {
        width: 12,
        anchor: "center",
        dimBackground: true,
      });
      await renderAndFlush(tui, terminal);
      const viewport = terminal.getViewport();
      const written = terminal.written();
      assert.ok(
        written.includes("\x1b[2mBASE CONTENT"),
        `expected dimmed base line, got ${JSON.stringify(written)}`,
      );
      assert.ok(viewport.some((line) => line.includes("DIALOG")));
      tui.stop();
    });

    void it("uses a uniform default backdrop beside a centered modal", async () => {
      const terminal = new RecordingTerminal(40, 10);
      const tui = new TUI(terminal);
      tui.addChild(
        new StaticOverlay(
          Array.from(
            { length: terminal.rows },
            (_, index) => `\x1b[48;2;36;37;43m${`base ${index}`.padEnd(terminal.columns)}\x1b[49m`,
          ),
        ),
      );
      tui.start();
      await terminal.waitForRender();
      tui.showOverlay(new StaticOverlay([`\x1b[48;2;1;2;3m${"DIALOG".padEnd(12)}\x1b[49m`]), {
        width: 12,
        anchor: "center",
        dimBackground: true,
      });
      await renderAndFlush(tui, terminal);

      const row = terminal.getViewport().findIndex((line) => line.includes("DIALOG"));
      assert.ok(row >= 0, "dialog row should render");
      assert.strictEqual(terminal.isCellDim(row, 0), true, "background text should stay dimmed");
      assert.strictEqual(
        terminal.isCellBackgroundDefault(row, 15),
        false,
        "modal background should remain painted",
      );
      for (let column = 26; column < terminal.columns; column += 1) {
        assert.strictEqual(
          terminal.isCellDim(row, column),
          false,
          `blank cell ${column} should not carry dim intensity`,
        );
        assert.strictEqual(
          terminal.isCellBackgroundDefault(row, column),
          true,
          `blank cell ${column} should use the default modal backdrop`,
        );
      }
      tui.stop();
    });
  });
  void describe("width overflow protection", () => {
    void it("should truncate overlay lines that exceed declared width", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      // Overlay declares width 20 but renders lines much wider
      const overlay = new StaticOverlay(["X".repeat(100)]);

      tui.addChild(new EmptyContent());
      tui.showOverlay(overlay, { width: 20 });
      tui.start();
      await renderAndFlush(tui, terminal);

      // Overlay must be rendered at the declared width and truncated to it
      assert.strictEqual(overlay.requestedWidth, 20);
      const viewport = terminal.getViewport();
      const overlayLines = viewport.filter((line) => line.includes("X"));
      assert.ok(overlayLines.length > 0, "overlay content should be visible");
      for (const line of overlayLines) {
        assert.strictEqual(
          (line.match(/X/g) ?? []).length,
          20,
          "overlay line should be truncated to the declared width",
        );
      }
      tui.stop();
    });

    void it("should handle overlay with complex ANSI sequences without crashing", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      // Simulate complex ANSI content like the crash log showed
      const complexLine =
        "\x1b[48;2;40;50;40m \x1b[38;2;128;128;128mSome styled content\x1b[39m\x1b[49m" +
        "\x1b]8;;http://example.com\x07link\x1b]8;;\x07" +
        " more content ".repeat(10);
      const overlay = new StaticOverlay([complexLine, complexLine, complexLine]);

      tui.addChild(new EmptyContent());
      tui.showOverlay(overlay, { width: 60 });
      tui.start();
      await renderAndFlush(tui, terminal);

      // Overlay must be rendered at the declared width and composited
      assert.strictEqual(overlay.requestedWidth, 60);
      const viewport = terminal.getViewport();
      assert.ok(
        viewport.some((line) => line.includes("Some styled content")),
        "overlay content should be visible",
      );
      tui.stop();
    });

    void it("should handle overlay composited on styled base content", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);

      // Base content with styling
      class StyledContent implements Component {
        render(width: number): string[] {
          const styledLine = `\x1b[1m\x1b[38;2;255;0;0m${"X".repeat(width)}\x1b[0m`;
          return [styledLine, styledLine, styledLine];
        }
        invalidate(): void {}
      }

      const overlay = new StaticOverlay(["OVERLAY"]);

      tui.addChild(new StyledContent());
      tui.showOverlay(overlay, { width: 20, anchor: "center" });
      tui.start();
      await renderAndFlush(tui, terminal);

      // Overlay must be rendered at the declared width and visible on top
      assert.strictEqual(overlay.requestedWidth, 20);
      const viewport = terminal.getViewport();
      const hasOverlay = viewport.some((line) => line?.includes("OVERLAY"));
      assert.ok(hasOverlay, "Overlay should be visible");
      tui.stop();
    });

    void it("should handle wide characters at overlay boundary", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      // Wide chars (each takes 2 columns) at the edge of declared width
      const wideCharLine = "中文日本語한글テスト漢字"; // Mix of CJK chars
      const overlay = new StaticOverlay([wideCharLine]);

      tui.addChild(new EmptyContent());
      tui.showOverlay(overlay, { width: 15 }); // Odd width to potentially hit boundary
      tui.start();
      await renderAndFlush(tui, terminal);

      // Overlay must be rendered at the declared width and still visible
      assert.strictEqual(overlay.requestedWidth, 15);
      const viewport = terminal.getViewport();
      assert.ok(
        viewport.some((line) => line?.includes("中")),
        "wide-char overlay content should be visible",
      );
      tui.stop();
    });

    void it("should handle overlay positioned at terminal edge", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      // Overlay positioned at right edge with content that exceeds declared width
      const overlay = new StaticOverlay(["X".repeat(50)]);

      tui.addChild(new EmptyContent());
      // Position at col 60 with width 20 - should fit exactly at right edge
      tui.showOverlay(overlay, { col: 60, width: 20 });
      tui.start();
      await renderAndFlush(tui, terminal);

      // Overlay must be rendered at the declared width and truncated to it
      assert.strictEqual(overlay.requestedWidth, 20);
      const viewport = terminal.getViewport();
      const edgeLines = viewport.filter((line) => line.includes("X"));
      assert.ok(edgeLines.length > 0, "overlay content should be visible at the right edge");
      for (const line of edgeLines) {
        assert.strictEqual(
          (line.match(/X/g) ?? []).length,
          20,
          "overlay line should be truncated to the declared width",
        );
        assert.ok(
          line.trimEnd().endsWith("X"),
          "overlay should reach the right edge of the terminal",
        );
      }
      tui.stop();
    });

    void it("should handle overlay on base content with OSC sequences", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);

      // Base content with OSC 8 hyperlinks (like file paths in agent output)
      class HyperlinkContent implements Component {
        render(width: number): string[] {
          const link = `\x1b]8;;file:///path/to/file.ts\x07file.ts\x1b]8;;\x07`;
          const line = `See ${link} for details ${"X".repeat(width - 30)}`;
          return [line, line, line];
        }
        invalidate(): void {}
      }

      const overlay = new StaticOverlay(["OVERLAY-TEXT"]);

      tui.addChild(new HyperlinkContent());
      tui.showOverlay(overlay, { anchor: "center", width: 20 });
      tui.start();
      await renderAndFlush(tui, terminal);

      // Should not crash - this was the original bug scenario
      const viewport = terminal.getViewport();
      assert.ok(viewport.length > 0);
      tui.stop();
    });
  });

  void describe("width percentage", () => {
    void it("should render overlay at percentage of terminal width", async () => {
      const terminal = new VirtualTerminal(100, 24);
      const tui = new TUI(terminal);
      const overlay = new StaticOverlay(["test"]);

      tui.addChild(new EmptyContent());
      tui.showOverlay(overlay, { width: "50%" });
      tui.start();
      await renderAndFlush(tui, terminal);

      assert.strictEqual(overlay.requestedWidth, 50);
      tui.stop();
    });

    void it("should respect minWidth when widthPercent results in smaller width", async () => {
      const terminal = new VirtualTerminal(100, 24);
      const tui = new TUI(terminal);
      const overlay = new StaticOverlay(["test"]);

      tui.addChild(new EmptyContent());
      tui.showOverlay(overlay, { width: "10%", minWidth: 30 });
      tui.start();
      await renderAndFlush(tui, terminal);

      assert.strictEqual(overlay.requestedWidth, 30);
      tui.stop();
    });
  });

  void describe("anchor positioning", () => {
    void it("should position overlay at top-left", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      const overlay = new StaticOverlay(["TOP-LEFT"]);

      tui.addChild(new EmptyContent());
      tui.showOverlay(overlay, { anchor: "top-left", width: 10 });
      tui.start();
      await renderAndFlush(tui, terminal);

      const viewport = terminal.getViewport();
      assert.ok(
        viewport[0]?.startsWith("TOP-LEFT"),
        `Expected TOP-LEFT at start, got: ${viewport[0]}`,
      );
      tui.stop();
    });

    void it("should position overlay at bottom-right", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      const overlay = new StaticOverlay(["BTM-RIGHT"]);

      tui.addChild(new EmptyContent());
      tui.showOverlay(overlay, { anchor: "bottom-right", width: 10 });
      tui.start();
      await renderAndFlush(tui, terminal);

      const viewport = terminal.getViewport();
      // Should be on last row, ending at last column
      const lastRow = viewport[23];
      assert.ok(lastRow?.includes("BTM-RIGHT"), `Expected BTM-RIGHT on last row, got: ${lastRow}`);
      assert.ok(
        lastRow?.trimEnd().endsWith("BTM-RIGHT"),
        `Expected BTM-RIGHT at end, got: ${lastRow}`,
      );
      tui.stop();
    });

    void it("should position overlay at top-center", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      const overlay = new StaticOverlay(["CENTERED"]);

      tui.addChild(new EmptyContent());
      tui.showOverlay(overlay, { anchor: "top-center", width: 10 });
      tui.start();
      await renderAndFlush(tui, terminal);

      const viewport = terminal.getViewport();
      // Should be on first row, centered horizontally
      const firstRow = viewport[0];
      assert.ok(firstRow?.includes("CENTERED"), `Expected CENTERED on first row, got: ${firstRow}`);
      // Check it's roughly centered (col 35 for width 10 in 80 col terminal)
      const colIndex = firstRow?.indexOf("CENTERED") ?? -1;
      assert.ok(colIndex >= 30 && colIndex <= 40, `Expected centered, got col ${colIndex}`);
      tui.stop();
    });
  });

  void describe("margin", () => {
    void it("should clamp negative margins to zero", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      const overlay = new StaticOverlay(["NEG-MARGIN"]);

      tui.addChild(new EmptyContent());
      // Negative margins should be treated as 0
      tui.showOverlay(overlay, {
        anchor: "top-left",
        width: 12,
        margin: { top: -5, left: -10, right: 0, bottom: 0 },
      });
      tui.start();
      await renderAndFlush(tui, terminal);

      const viewport = terminal.getViewport();
      // Should be at row 0, col 0 (negative margins clamped to 0)
      assert.ok(
        viewport[0]?.startsWith("NEG-MARGIN"),
        `Expected NEG-MARGIN at start of row 0, got: ${viewport[0]}`,
      );
      tui.stop();
    });

    void it("should respect margin as number", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      const overlay = new StaticOverlay(["MARGIN"]);

      tui.addChild(new EmptyContent());
      tui.showOverlay(overlay, { anchor: "top-left", width: 10, margin: 5 });
      tui.start();
      await renderAndFlush(tui, terminal);

      const viewport = terminal.getViewport();
      // Should be on row 5 (not 0) due to margin
      assert.ok(!viewport[0]?.includes("MARGIN"), "Should not be on row 0");
      assert.ok(!viewport[4]?.includes("MARGIN"), "Should not be on row 4");
      assert.ok(viewport[5]?.includes("MARGIN"), `Expected MARGIN on row 5, got: ${viewport[5]}`);
      // Should start at col 5 (not 0)
      const colIndex = viewport[5]?.indexOf("MARGIN") ?? -1;
      assert.strictEqual(colIndex, 5, `Expected col 5, got ${colIndex}`);
      tui.stop();
    });

    void it("should respect margin object", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      const overlay = new StaticOverlay(["MARGIN"]);

      tui.addChild(new EmptyContent());
      tui.showOverlay(overlay, {
        anchor: "top-left",
        width: 10,
        margin: { top: 2, left: 3, right: 0, bottom: 0 },
      });
      tui.start();
      await renderAndFlush(tui, terminal);

      const viewport = terminal.getViewport();
      assert.ok(viewport[2]?.includes("MARGIN"), `Expected MARGIN on row 2, got: ${viewport[2]}`);
      const colIndex = viewport[2]?.indexOf("MARGIN") ?? -1;
      assert.strictEqual(colIndex, 3, `Expected col 3, got ${colIndex}`);
      tui.stop();
    });
  });

  void describe("offset", () => {
    void it("should apply offsetX and offsetY from anchor position", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      const overlay = new StaticOverlay(["OFFSET"]);

      tui.addChild(new EmptyContent());
      tui.showOverlay(overlay, { anchor: "top-left", width: 10, offsetX: 10, offsetY: 5 });
      tui.start();
      await renderAndFlush(tui, terminal);

      const viewport = terminal.getViewport();
      assert.ok(viewport[5]?.includes("OFFSET"), `Expected OFFSET on row 5, got: ${viewport[5]}`);
      const colIndex = viewport[5]?.indexOf("OFFSET") ?? -1;
      assert.strictEqual(colIndex, 10, `Expected col 10, got ${colIndex}`);
      tui.stop();
    });
  });

  void describe("percentage positioning", () => {
    void it("should position with rowPercent and colPercent", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      const overlay = new StaticOverlay(["PCT"]);

      tui.addChild(new EmptyContent());
      // 50% should center both ways
      tui.showOverlay(overlay, { width: 10, row: "50%", col: "50%" });
      tui.start();
      await renderAndFlush(tui, terminal);

      const viewport = terminal.getViewport();
      // Find the row with PCT
      let foundRow = -1;
      for (let i = 0; i < viewport.length; i++) {
        if (viewport[i]?.includes("PCT")) {
          foundRow = i;
          break;
        }
      }
      // Should be roughly centered vertically (row ~11-12 for 24 row terminal)
      assert.ok(foundRow >= 10 && foundRow <= 13, `Expected centered row, got ${foundRow}`);
      tui.stop();
    });

    void it("rowPercent 0 should position at top", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      const overlay = new StaticOverlay(["TOP"]);

      tui.addChild(new EmptyContent());
      tui.showOverlay(overlay, { width: 10, row: "0%" });
      tui.start();
      await renderAndFlush(tui, terminal);

      const viewport = terminal.getViewport();
      assert.ok(viewport[0]?.includes("TOP"), `Expected TOP on row 0, got: ${viewport[0]}`);
      tui.stop();
    });

    void it("rowPercent 100 should position at bottom", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      const overlay = new StaticOverlay(["BOTTOM"]);

      tui.addChild(new EmptyContent());
      tui.showOverlay(overlay, { width: 10, row: "100%" });
      tui.start();
      await renderAndFlush(tui, terminal);

      const viewport = terminal.getViewport();
      assert.ok(
        viewport[23]?.includes("BOTTOM"),
        `Expected BOTTOM on last row, got: ${viewport[23]}`,
      );
      tui.stop();
    });
  });

  void describe("maxHeight", () => {
    void it("should truncate overlay to maxHeight", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      const overlay = new StaticOverlay(["Line 1", "Line 2", "Line 3", "Line 4", "Line 5"]);

      tui.addChild(new EmptyContent());
      tui.showOverlay(overlay, { maxHeight: 3 });
      tui.start();
      await renderAndFlush(tui, terminal);

      const viewport = terminal.getViewport();
      const content = viewport.join("\n");
      assert.ok(content.includes("Line 1"), "Should include Line 1");
      assert.ok(content.includes("Line 2"), "Should include Line 2");
      assert.ok(content.includes("Line 3"), "Should include Line 3");
      assert.ok(!content.includes("Line 4"), "Should NOT include Line 4");
      assert.ok(!content.includes("Line 5"), "Should NOT include Line 5");
      tui.stop();
    });

    void it("should truncate overlay to maxHeightPercent", async () => {
      const terminal = new VirtualTerminal(80, 10);
      const tui = new TUI(terminal);
      // 10 lines in a 10 row terminal with 50% maxHeight should show 5 lines
      const overlay = new StaticOverlay([
        "L1",
        "L2",
        "L3",
        "L4",
        "L5",
        "L6",
        "L7",
        "L8",
        "L9",
        "L10",
      ]);

      tui.addChild(new EmptyContent());
      tui.showOverlay(overlay, { maxHeight: "50%" });
      tui.start();
      await renderAndFlush(tui, terminal);

      const viewport = terminal.getViewport();
      const content = viewport.join("\n");
      assert.ok(content.includes("L1"), "Should include L1");
      assert.ok(content.includes("L5"), "Should include L5");
      assert.ok(!content.includes("L6"), "Should NOT include L6");
      tui.stop();
    });
  });

  void describe("absolute positioning", () => {
    void it("row and col should override anchor", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);
      const overlay = new StaticOverlay(["ABSOLUTE"]);

      tui.addChild(new EmptyContent());
      // Even with bottom-right anchor, row/col should win
      tui.showOverlay(overlay, { anchor: "bottom-right", row: 3, col: 5, width: 10 });
      tui.start();
      await renderAndFlush(tui, terminal);

      const viewport = terminal.getViewport();
      assert.ok(
        viewport[3]?.includes("ABSOLUTE"),
        `Expected ABSOLUTE on row 3, got: ${viewport[3]}`,
      );
      const colIndex = viewport[3]?.indexOf("ABSOLUTE") ?? -1;
      assert.strictEqual(colIndex, 5, `Expected col 5, got ${colIndex}`);
      tui.stop();
    });
  });

  void describe("stacked overlays", () => {
    void it("should render multiple overlays with later ones on top", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);

      tui.addChild(new EmptyContent());

      // First overlay at top-left
      const overlay1 = new StaticOverlay(["FIRST-OVERLAY"]);
      tui.showOverlay(overlay1, { anchor: "top-left", width: 20 });

      // Second overlay at top-left (should cover part of first)
      const overlay2 = new StaticOverlay(["SECOND"]);
      tui.showOverlay(overlay2, { anchor: "top-left", width: 10 });

      tui.start();
      await renderAndFlush(tui, terminal);

      const viewport = terminal.getViewport();
      // Second overlay should be visible (on top)
      assert.ok(viewport[0]?.includes("SECOND"), `Expected SECOND on row 0, got: ${viewport[0]}`);
      // Part of first overlay might still be visible after SECOND
      // FIRST-OVERLAY is 13 chars, SECOND is 6 chars, so "OVERLAY" part might show
      tui.stop();
    });

    void it("should handle overlays at different positions without interference", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);

      tui.addChild(new EmptyContent());

      // Overlay at top-left
      const overlay1 = new StaticOverlay(["TOP-LEFT"]);
      tui.showOverlay(overlay1, { anchor: "top-left", width: 15 });

      // Overlay at bottom-right
      const overlay2 = new StaticOverlay(["BTM-RIGHT"]);
      tui.showOverlay(overlay2, { anchor: "bottom-right", width: 15 });

      tui.start();
      await renderAndFlush(tui, terminal);

      const viewport = terminal.getViewport();
      // Both should be visible
      assert.ok(
        viewport[0]?.includes("TOP-LEFT"),
        `Expected TOP-LEFT on row 0, got: ${viewport[0]}`,
      );
      assert.ok(
        viewport[23]?.includes("BTM-RIGHT"),
        `Expected BTM-RIGHT on row 23, got: ${viewport[23]}`,
      );
      tui.stop();
    });

    void it("should properly hide overlays in stack order", async () => {
      const terminal = new VirtualTerminal(80, 24);
      const tui = new TUI(terminal);

      tui.addChild(new EmptyContent());

      // Show two overlays
      const overlay1 = new StaticOverlay(["FIRST"]);
      tui.showOverlay(overlay1, { anchor: "top-left", width: 10 });

      const overlay2 = new StaticOverlay(["SECOND"]);
      tui.showOverlay(overlay2, { anchor: "top-left", width: 10 });

      tui.start();
      await renderAndFlush(tui, terminal);

      // Second should be visible
      let viewport = terminal.getViewport();
      assert.ok(viewport[0]?.includes("SECOND"), "SECOND should be visible initially");

      // Hide top overlay
      tui.hideOverlay();
      await renderAndFlush(tui, terminal);

      // First should now be visible
      viewport = terminal.getViewport();
      assert.ok(viewport[0]?.includes("FIRST"), "FIRST should be visible after hiding SECOND");

      tui.stop();
    });
  });
});
