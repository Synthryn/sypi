import { describe, expect, it } from "vitest";
import { ReviewWorkspaceComponent, type ReviewWorkspaceTheme } from "../src/core/tui/review-workspace.ts";

const theme: ReviewWorkspaceTheme = {
	accent: (text) => `a:${text}`,
	muted: (text) => `m:${text}`,
	selected: (text) => `s:${text}`,
	added: (text) => `+:${text}`,
	removed: (text) => `-:${text}`,
	warning: (text) => `w:${text}`,
};

const branches = [
	{ ref: "feature/review", current: true },
	{ ref: "main", default: true },
	{ ref: "release/next" },
] as const;

describe("review workspace component", () => {
	it("keeps independent fuzzy selectors visible in a two-column workspace", () => {
		const component = new ReviewWorkspaceComponent({
			branches,
			overview: { files: [{ path: "src/a.ts", additions: 4, deletions: 2 }], capped: false },
			theme,
			onDone: () => {},
		});
		component.handleInput("f");
		component.handleInput("\t");
		component.handleInput("r");
		const view = component.render(120).join("\n");
		expect(view).toContain("destination   filter: f");
		expect(view).toContain("source]  filter: r");
		expect(view).toContain("main...feature/review");
	});

	it("supports keyboard confirmation, trusted ticket input, and compact layout", () => {
		let result: unknown;
		const component = new ReviewWorkspaceComponent({
			branches,
			overview: { files: [], capped: true },
			ticketCapability: { trustedProject: true, integrationAvailable: true },
			theme,
			onDone: (value) => {
				result = value;
			},
		});
		component.handleInput("\t");
		component.handleInput("\t");
		for (const character of "PROJ-12") component.handleInput(character);
		component.handleInput("\r");
		component.handleInput("\r");
		expect(result).toEqual({ destination: "main", source: "feature/review", ticket: "PROJ-12" });
		const compact = component.render(20).join("\n");
		expect(compact).toContain("tab switches to source");
		expect(compact).toContain("diff preview is capped");
		expect(component.render(80).join("\n")).toContain(" │ ");
		expect(component.render(160).join("\n")).toContain("diff overview");
	});

	it("cancels on escape without a review request", () => {
		let result: unknown = "not called";
		const component = new ReviewWorkspaceComponent({
			branches,
			overview: { files: [], capped: false },
			theme,
			onDone: (value) => {
				result = value;
			},
		});
		component.handleInput("\u001b");
		expect(result).toBeUndefined();
	});

	it("refreshes the overview for each chosen comparison and preserves it across responsive renders", async () => {
		const requested: string[] = [];
		let renders = 0;
		const component = new ReviewWorkspaceComponent({
			branches,
			overview: { files: [], capped: false },
			loadOverview: async (destination, source) => {
				requested.push(`${destination}...${source}`);
				return { files: [{ path: `${source}.ts`, additions: 7, deletions: 3 }], capped: false };
			},
			requestRender: () => {
				renders += 1;
			},
			theme,
			onDone: () => {},
		});
		component.handleInput("\t");
		component.handleInput("\u001b[B");
		component.handleInput("\u001b[B");
		component.handleInput("\r");
		expect(component.render(20).join("\n")).toContain("updating selected comparison");
		await Promise.resolve();
		await Promise.resolve();
		expect(requested).toEqual(["main...release/next"]);
		expect(renders).toBeGreaterThanOrEqual(2);
		const narrow = component.render(20).join("\n");
		expect(narrow).toContain("a:main...");
		expect(narrow).toContain("a:release/next");
		expect(narrow).toContain("+7 -3");
		for (const width of [80, 160]) {
			const wide = component.render(width).join("\n");
			expect(wide).toContain("main...release/next");
			expect(wide).toContain("7 additions");
		}
	});

	it("renders a bounded per-file diff preview without clipping narrow controls", () => {
		const component = new ReviewWorkspaceComponent({
			branches,
			overview: {
				files: [
					{ path: "src/very-long-component-name.ts", additions: 12, deletions: 3 },
					{ path: "src/second.ts", additions: 1, deletions: 0 },
					{ path: "src/third.ts", additions: 2, deletions: 5 },
				],
				capped: false,
			},
			theme,
			onDone: () => {},
		});
		const narrow = component.render(20).join("\n");
		expect(narrow).toContain("destination\na:main...\nm:source\na:feature/review");
		expect(narrow).toContain("3 files\n+15 -8");
		expect(narrow).toContain("+12");
		expect(narrow).toContain("-3");
		expect(narrow).toContain("src/secon");
		expect(narrow).not.toContain("third.ts");
		const wide = component.render(160).join("\n");
		expect(wide).toContain("very-long-component-name.ts");
		expect(wide).toContain("third.ts");
	});
});
