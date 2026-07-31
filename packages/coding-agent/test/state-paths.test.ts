import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { projectStateKey } from "../src/core/state-paths.ts";

describe("state paths", () => {
	const roots: string[] = [];

	afterEach(() => {
		for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
	});

	it("creates a deterministic filesystem-safe project key", () => {
		const root = mkdtempSync(join(tmpdir(), "sypi-state-paths-"));
		roots.push(root);
		const cwd = join(root, "project with spaces");
		mkdirSync(cwd);

		const key = projectStateKey(cwd);
		expect(key).toMatch(/^project_with_spaces-[0-9a-f]{8}$/);
		expect(projectStateKey(join(cwd, "."))).toBe(key);
	});

	it("does not inspect or create product or legacy state", () => {
		const root = mkdtempSync(join(tmpdir(), "sypi-state-paths-"));
		roots.push(root);
		const cwd = join(root, "project");
		const legacyDir = join(cwd, ".pi");
		mkdirSync(legacyDir, { recursive: true });
		const sentinel = join(legacyDir, "sentinel");
		writeFileSync(sentinel, "unchanged");

		expect(projectStateKey(cwd)).toMatch(/^project-[0-9a-f]{8}$/);
		expect(readFileSync(sentinel, "utf-8")).toBe("unchanged");
		expect(existsSync(join(cwd, ".sypi"))).toBe(false);
	});
});
