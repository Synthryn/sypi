import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	EXTENSION_API_VERSION,
	parseSypiPackageManifest,
	projectStateDir,
	projectStateKey,
	type SypiExtensionManifest,
} from "../src/extension-api.ts";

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
});
