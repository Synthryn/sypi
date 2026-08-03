import assert from "node:assert";
import { describe, it } from "node:test";
import { type Component, TUI } from "../src/tui.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

class SimpleContent implements Component {
	private lines: string[];

	constructor(lines: string[]) {
		this.lines = lines;
	}

	render(): string[] {
		return this.lines;
	}
	invalidate() {}
}

class SimpleOverlay implements Component {
	render(): string[] {
		return ["OVERLAY_TOP", "OVERLAY_MID", "OVERLAY_BOT"];
	}
	invalidate() {}
}

describe("TUI overlay with short content", () => {
	it("should render overlay when content is shorter than terminal height", async () => {
		// Terminal has 24 rows, but content only has 3 lines
		const terminal = new VirtualTerminal(80, 24);
		const tui = new TUI(terminal);

		// Only 3 lines of content
		tui.addChild(new SimpleContent(["Line 1", "Line 2", "Line 3"]));

		// Show overlay centered - should be around row 10 in a 24-row terminal
		const overlay = new SimpleOverlay();
		tui.showOverlay(overlay);

		// Trigger render
		tui.start();
		await terminal.waitForRender();

		const viewport = terminal.getViewport();
		const hasOverlay = viewport.some((line) => line.includes("OVERLAY"));

		console.log("Terminal rows:", terminal.rows);
		console.log("Content lines: 3");
		console.log("Overlay visible:", hasOverlay);

		if (!hasOverlay) {
			console.log("\nViewport contents:");
			for (let i = 0; i < viewport.length; i++) {
				console.log(`  [${i}]: "${viewport[i]}"`);
			}
		}

		assert.ok(hasOverlay, "Overlay should be visible when content is shorter than terminal");

		tui.stop();
	});

	it("keeps a short application frame bottom-anchored while a centered overlay is open", async () => {
		const terminal = new VirtualTerminal(20, 10);
		const tui = new TUI(terminal);
		tui.setApplicationViewport(true);
		tui.addChild(new SimpleContent(["m0", "m1", "m2", "m3"]));
		tui.addChild(new SimpleContent(["compose", "footer"]));
		tui.start();
		await terminal.waitForRender();
		const before = terminal.getViewport();
		// Frame is bottom-anchored before the overlay opens.
		assert.strictEqual(before[0], "");
		assert.ok(before[4]?.includes("m0"), `frame should sit at the bottom, got ${JSON.stringify(before)}`);

		const overlay = new SimpleOverlay();
		tui.showOverlay(overlay, { anchor: "center", width: 14, maxHeight: "80%" });
		await terminal.waitForRender();
		const during = terminal.getViewport();
		// The frame must not jump to the top: same rows, overlay composited over it.
		assert.ok(during[4]?.includes("m0"), `frame jumped; got ${JSON.stringify(during)}`);
		assert.ok(during[9]?.includes("footer"), `frame moved; got ${JSON.stringify(during)}`);
		assert.ok(during.some((line) => line.includes("OVERLAY")));

		tui.hideOverlay();
		await terminal.waitForRender();
		assert.deepStrictEqual(terminal.getViewport(), before, "closing the overlay must restore the exact frame");
		tui.stop();
	});

	it("keeps a scrolled application frame in place while a centered overlay is open", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const tui = new TUI(terminal);
		tui.setApplicationViewport(true);
		tui.addChild(new SimpleContent(["m0", "m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9"]));
		tui.addChild(new SimpleContent(["compose", "footer"]));
		tui.start();
		await terminal.waitForRender();
		const before = terminal.getViewport();
		assert.ok(before[0]?.includes("m6"), `expected scrolled frame, got ${JSON.stringify(before)}`);

		const overlay = new SimpleOverlay();
		tui.showOverlay(overlay, { anchor: "center", width: 14, maxHeight: "80%" });
		await terminal.waitForRender();
		const during = terminal.getViewport();
		assert.ok(during[0]?.includes("m6"), `scrolled frame moved; got ${JSON.stringify(during)}`);
		assert.ok(during[5]?.includes("footer"), `scrolled frame moved; got ${JSON.stringify(during)}`);

		tui.hideOverlay();
		await terminal.waitForRender();
		assert.deepStrictEqual(terminal.getViewport(), before, "closing the overlay must restore the exact frame");
		tui.stop();
	});
});
