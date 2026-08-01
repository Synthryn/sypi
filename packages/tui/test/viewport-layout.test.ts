import assert from "node:assert";
import { describe, it } from "node:test";
import { Text } from "../src/components/text.ts";
import { ViewportLayout } from "../src/components/viewport.ts";
import { TUI, type Component } from "../src/tui.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

class Lines implements Component {
	constructor(readonly lines: string[]) {}
	render(): string[] {
		return this.lines;
	}
	invalidate(): void {}
}

class DynamicLines implements Component {
	lines: string[];
	constructor(lines: string[]) {
		this.lines = lines;
	}
	render(): string[] {
		return this.lines;
	}
	invalidate(): void {}
}

class RecordingTerminal extends VirtualTerminal {
	readonly writes: string[] = [];
	supportsAlternate = true;
	override get supportsAlternateScreen(): boolean {
		return this.supportsAlternate;
	}
	override write(data: string): void {
		this.writes.push(data);
		super.write(data);
	}
}

describe("ViewportLayout", () => {
	it("keeps trailing controls at bottom while transcript grows", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const layout = new ViewportLayout(
			new Lines(["context"]),
			new Lines(["old 1", "old 2", "old 3", "old 4", "old 5"]),
			new Lines(["compose", "footer"]),
		);
		const tui = new TUI(terminal);
		tui.setApplicationViewport(true);
		tui.addChild(layout);
		tui.start();
		await terminal.waitForRender();
		const viewport = terminal.getViewport();
		assert.deepStrictEqual(viewport, ["context", "old 3", "old 4", "old 5", "compose", "footer"]);
		tui.stop();
	});

	it("balances application alternate screen lifecycle", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TUI(terminal);
		tui.setApplicationViewport(true);
		tui.addChild(new Text("compose"));
		tui.start();
		await terminal.waitForRender();
		tui.stop();
		const writes = terminal.writes.join("");
		assert.strictEqual((writes.match(/\x1b\[\?1049h/g) ?? []).length, 1);
		assert.strictEqual((writes.match(/\x1b\[\?1049l/g) ?? []).length, 1);
	});

	it("reallocates transcript rows after a resize without moving composer", async () => {
		const terminal = new VirtualTerminal(20, 6);
		const transcript = new DynamicLines(["one", "two", "three", "four", "five", "six"]);
		const tui = new TUI(terminal);
		tui.setApplicationViewport(true);
		tui.addChild(new ViewportLayout(new Lines(["context"]), transcript, new Lines(["compose", "footer"])));
		tui.start();
		await terminal.waitForRender();
		terminal.resize(20, 4);
		await terminal.waitForRender();
		assert.deepStrictEqual(terminal.getViewport(), ["context", "six", "compose", "footer"]);
		terminal.resize(20, 7);
		await terminal.waitForRender();
		assert.deepStrictEqual(terminal.getViewport(), ["context", "three", "four", "five", "six", "compose", "footer"]);
		tui.stop();
	});

	it("reuses application alternate buffer for fullscreen destinations", async () => {
		const terminal = new RecordingTerminal(20, 4);
		const tui = new TUI(terminal);
		tui.setApplicationViewport(true);
		tui.addChild(new Lines(["base"]));
		tui.start();
		await terminal.waitForRender();
		const handle = tui.showOverlay(new Lines(["board"]), { fullscreen: true });
		await terminal.waitForRender();
		handle.hide();
		await terminal.waitForRender();
		assert.strictEqual((terminal.writes.join("").match(/\x1b\[\?1049h/g) ?? []).length, 1);
		tui.stop();
	});

	it("renders in place when alternate screen is unavailable", async () => {
		const terminal = new RecordingTerminal(20, 4);
		terminal.supportsAlternate = false;
		const tui = new TUI(terminal);
		tui.setApplicationViewport(true);
		tui.addChild(new Text("compose"));
		tui.start();
		await terminal.waitForRender();
		tui.stop();
		assert.doesNotMatch(terminal.writes.join(""), /\x1b\[\?1049[hl]/);
	});
});
