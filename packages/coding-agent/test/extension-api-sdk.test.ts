import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	EXTENSION_API_VERSION,
	isValidExtensionApiRange,
	parseSypiPackageManifest,
	projectStateDir,
	projectStateKey,
	satisfiesExtensionApi,
	type OverlayFactory,
	type OverlayHost,
	type SypiExtensionManifest,
	type UsageSnapshotReader,
} from "../src/extension-api.ts";

const sdkBoardFactory: OverlayFactory<string> = () => ({
	render: () => [],
	invalidate: () => {},
});

const sdkBoardHost: OverlayHost = {
	custom: async <T>(): Promise<T> => {
		throw new Error("unused board host");
	},
};

const readSdkUsage: UsageSnapshotReader = async (options) => ({
	providers: [
		{
			id: "provider",
			label: "Provider",
			observedAt: 10,
			items: [
				{
					kind: "window",
					name: "fiveHour",
					utilization: options?.refresh === true ? 42 : 41,
					peakUtilization: 50,
					rollovers: 1,
					stale: false,
					expired: false,
				},
			],
		},
	],
	warnAt: 75,
	criticalAt: 90,
	freshnessMs: 600_000,
});

describe("extension api sdk", () => {
	const roots: string[] = [];
	const originalStateDir = process.env["SYPI_CODING_AGENT_DIR"];

	afterEach(() => {
		if (originalStateDir === undefined) delete process.env["SYPI_CODING_AGENT_DIR"];
		else process.env["SYPI_CODING_AGENT_DIR"] = originalStateDir;
		for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
	});

	it("exposes the owned manifest parser and discriminated extension metadata", () => {
		const result = parseSypiPackageManifest(
			JSON.stringify({
				sypi: { extensionApi: `>=${EXTENSION_API_VERSION}`, extensions: ["index.ts"] },
			}),
		);

		expect(result.status).toBe("valid");
		if (result.status !== "valid" || result.manifest.kind !== "extension") {
			throw new Error("expected a valid extension manifest");
		}
		const manifest: SypiExtensionManifest = result.manifest;
		expect(manifest.extensions).toEqual(["index.ts"]);
	});

	it("exposes the exact range grammar enforced by the loader", () => {
		expect(isValidExtensionApiRange(">=0.1 <2.0")).toBe(true);
		expect(satisfiesExtensionApi(EXTENSION_API_VERSION, ">=0.1 <2.0")).toBe(true);
		expect(satisfiesExtensionApi(EXTENSION_API_VERSION, "~0.1")).toBe(false);
		expect(satisfiesExtensionApi(EXTENSION_API_VERSION, "0.1.0")).toBe(false);
	});

	it("provides a lazy, project-scoped state directory for optional extensions", () => {
		const root = mkdtempSync(join(tmpdir(), "sypi-extension-state-"));
		roots.push(root);
		process.env["SYPI_CODING_AGENT_DIR"] = root;
		const cwd = join(root, "project");

		const directory = projectStateDir("tasks", cwd);

		expect(directory).toBe(join(root, "tasks", projectStateKey(cwd)));
		expect(existsSync(directory)).toBe(true);
		expect(() => projectStateDir("../tasks", cwd)).toThrow(/extension state domain/);
	});

	it("exposes board adapters and a storage-neutral usage snapshot", async () => {
		expect(sdkBoardFactory).toBeTypeOf("function");
		expect(sdkBoardHost).toHaveProperty("custom");
		expect((await readSdkUsage({ refresh: true })).providers[0]?.items[0]).toMatchObject({
			kind: "window",
			utilization: 42,
		});
	});
});
