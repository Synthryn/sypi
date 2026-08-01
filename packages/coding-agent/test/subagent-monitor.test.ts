import type { SelectListTheme } from "@synthryn/sypi-tui";
import { describe, expect, it } from "vitest";
import {
	createSubagentMonitor,
	renderSubagentMonitorDetail,
	type SubagentMonitorDeps,
	type SubagentMonitorRecord,
} from "../src/index.ts";

const fg = (_color: string, text: string): string => text;
const theme: SelectListTheme = {
	selectedPrefix: (text) => text,
	selectedText: (text) => text,
	description: (text) => text,
	scrollInfo: (text) => text,
	noMatch: (text) => text,
};

function record(over: Partial<SubagentMonitorRecord> = {}): SubagentMonitorRecord {
	return {
		id: "agent-1",
		name: "reviewer",
		task: "check monitor parity",
		status: "running",
		startedAt: 0,
		...over,
	};
}

function monitor(records: readonly SubagentMonitorRecord[]) {
	const state = new Map(records.map((item) => [item.id, item]));
	const cancelled: string[] = [];
	const deps: SubagentMonitorDeps = {
		records,
		status: (id) => state.get(id),
		now: () => 2_000,
		cancel: (id) => cancelled.push(id),
		fg,
		listTheme: theme,
		requestRender: () => {},
		done: () => {},
	};
	return { component: createSubagentMonitor(deps), cancelled };
}

describe("package subagent monitor", () => {
	it("renders active context with an actionable empty state", () => {
		const active = monitor([record()]);
		expect(active.component.render(80).join("\n")).toContain("check monitor parity");
		active.component.dispose();
		const empty = monitor([]);
		expect(empty.component.render(80).join("\n")).toContain("start background work from /agents");
		empty.component.dispose();
	});

	it("uses equal keyboard and pointer drill-in paths", () => {
		const records = [record({ id: "a", name: "alpha", result: "alpha output" }), record({ id: "b", name: "bravo", result: "bravo output" })];
		const keyboard = monitor(records);
		keyboard.component.handleInput?.("\u001b[B");
		keyboard.component.handleInput?.("\r");
		expect(keyboard.component.render(80).join("\n")).toContain("bravo output");
		keyboard.component.dispose();

		const pointer = monitor(records);
		pointer.component.mouseTarget.activate(1);
		expect(pointer.component.render(80).join("\n")).toContain("bravo output");
		pointer.component.dispose();
	});

	it("uses equal keyboard and pointer selection before drill-in", () => {
		const records = [record({ id: "a", name: "alpha" }), record({ id: "b", name: "bravo" })];
		const keyboard = monitor(records);
		keyboard.component.handleInput?.("\u001b[B");
		expect(keyboard.component.render(80).join("\n")).toContain("bravo");
		keyboard.component.dispose();

		const pointer = monitor(records);
		pointer.component.mouseTarget.hover(1);
		expect(pointer.component.render(80).join("\n")).toContain("bravo");
		pointer.component.dispose();
	});

	it("cancels only live work", () => {
		const running = monitor([record({ id: "live" })]);
		running.component.handleInput?.("x");
		expect(running.cancelled).toEqual(["live"]);
		running.component.dispose();
		const done = monitor([record({ id: "done", status: "done" })]);
		done.component.handleInput?.("x");
		expect(done.cancelled).toEqual([]);
		done.component.dispose();
	});

	it("keeps details bounded to latest activity", () => {
		const tail = Array.from({ length: 12 }, (_, index) => `step ${index}`);
		const output = renderSubagentMonitorDetail(record({ tail }), 0, fg).join("\n");
		expect(output).toContain("step 11");
		expect(output).not.toContain("step 0");
	});
});
