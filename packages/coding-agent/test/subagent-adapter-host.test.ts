import { describe, expect, it } from "vitest";
import { createSubagentAdapterHost } from "../src/core/subagent-runtime.ts";

describe("SubagentAdapterHost", () => {
	function host() {
		return createSubagentAdapterHost({
			resolveProfile: (cwd, trusted) => ({ name: `${trusted ? "trusted" : "global"}:${cwd}` }),
			resolveRoster: (cwd, trusted) => ({ key: `${trusted ? "trusted" : "global"}:${cwd}` }),
			projectPath: (domain, cwd) => `/state/${domain}/${cwd}`,
			surface: { board: "board", form: "form", toolCard: "tool-card", render: "render" },
		});
	}

	it("reads trusted host policy and presentation seams without an extension", () => {
		const adapter = host();
		expect(adapter.profile("repo", true)).toEqual({ name: "trusted:repo" });
		expect(adapter.roster("repo", false)).toEqual({ key: "global:repo" });
		expect(adapter.projectPath("subagents", "repo")).toBe("/state/subagents/repo");
		expect(adapter.surface).toEqual({
			board: "board",
			form: "form",
			toolCard: "tool-card",
			render: "render",
		});
	});

	it("cancels tracked children before replacing a reload generation", async () => {
		const cancelled: string[] = [];
		const adapter = host();
		const first = await adapter.start("first");
		first.track("child-a", { cancel: () => { cancelled.push("child-a"); } });

		const second = await adapter.start("reload");

		expect(first.signal.aborted).toBe(true);
		expect(second.generation).toBe(2);
		expect(cancelled).toEqual(["child-a"]);
	});

	it("shutdown cancels current generation once", async () => {
		const cancelled: string[] = [];
		const adapter = host();
		const session = await adapter.start("first");
		session.track("child-a", { cancel: () => { cancelled.push("child-a"); } });

		const receipt = await adapter.shutdown();
		const repeat = await adapter.shutdown();

		expect(receipt?.cancelled.subagent).toBe(1);
		expect(cancelled).toEqual(["child-a"]);
		expect(repeat).toBeUndefined();
	});
});
