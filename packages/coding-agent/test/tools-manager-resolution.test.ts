import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	fdOnPath: false,
	rgOnPath: false,
	extractedRg: undefined as string | undefined,
	extractionError: undefined as Error | undefined,
}));

vi.mock("node:child_process", () => ({
	spawnSync: (command: string) => ({
		error: command === "fd" ? (state.fdOnPath ? undefined : new Error("missing")) : state.rgOnPath ? undefined : new Error("missing"),
	}),
}));

vi.mock("node:fs", async () => {
	const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
	return { ...actual, existsSync: () => false };
});

vi.mock("../src/config.ts", () => ({ getBinDir: () => "/managed-bin" }));
vi.mock("../src/utils/embedded-tools.ts", () => ({
	extractEmbeddedTool: async (binaryName: string) => {
		if (state.extractionError !== undefined) throw state.extractionError;
		return binaryName === "rg" ? state.extractedRg : undefined;
	},
}));

const { ensureTool, resetToolResolutions, toolResolutionReports } = await import("../src/utils/tools-manager.ts");

afterEach(() => {
	state.fdOnPath = false;
	state.rgOnPath = false;
	state.extractedRg = undefined;
	state.extractionError = undefined;
	resetToolResolutions();
});

describe("tool resolution reports", () => {
	it("records actual system, embedded, and pure-js fallback layers without another probe", async () => {
		state.fdOnPath = true;
		state.extractedRg = "/managed-bin/rg";

		await expect(ensureTool("fd", true)).resolves.toBe("fd");
		await expect(ensureTool("rg", true)).resolves.toBe("/managed-bin/rg");
		expect(toolResolutionReports()).toEqual([
			{ tool: "fd", layer: "system" },
			{ tool: "rg", layer: "embedded" },
		]);

		resetToolResolutions();
		state.fdOnPath = false;
		state.extractedRg = undefined;
		await expect(ensureTool("fd", true)).resolves.toBeUndefined();
		expect(toolResolutionReports()).toEqual([{ tool: "fd", layer: "pure-js" }]);
	});

	it("announces each pure-JS search fallback through the shared format", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => undefined);

		await expect(ensureTool("fd")).resolves.toBeUndefined();
		expect(log).toHaveBeenCalledWith(
			expect.stringContaining(
				"fallback: fd binary unavailable - searches use the slower built-in implementation;",
			),
		);

		resetToolResolutions();
		state.extractionError = new Error("archive corrupt");
		await expect(ensureTool("rg")).resolves.toBeUndefined();
		expect(log).toHaveBeenLastCalledWith(
			expect.stringContaining(
				"fallback: ripgrep binary unavailable - searches use the slower built-in implementation; embedded copy could not be unpacked (archive corrupt)",
			),
		);
	});
});
