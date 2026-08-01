import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@synthryn/sypi-tui";
import { afterEach, describe, expect, it } from "vitest";
import {
	ApplyPatchError,
	createApplyPatchToolDefinition,
	isApplyPatchModel,
	parseApplyPatch,
} from "../src/core/tools/apply-patch.ts";
import type { ExtensionContext } from "../src/core/extensions/types.ts";
import type { Theme } from "../src/modes/interactive/theme/theme.ts";

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), "sypi-apply-patch-"));
	tempDirs.push(directory);
	return directory;
}

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function context(provider: string, id: string): ExtensionContext {
	return { model: { provider, id } } as unknown as ExtensionContext;
}

function definition(cwd: string, allow = true) {
	return createApplyPatchToolDefinition(cwd, {
		projectWrite: {
			authority: {
				resolveTrust: () => ({ projectRoot: cwd, projectTrusted: true }),
				authorize: () => (allow ? { outcome: "allow" } : { outcome: "reject", reason: "write denied" }),
			},
		},
	});
}

const PATCH = `*** Begin Patch
*** Add File: added.txt
+added
*** Update File: existing.txt
@@
-before
+after
*** Delete File: deleted.txt
*** End Patch`;

describe("core apply_patch", () => {
	it("parses and applies an atomic authorized multi-file patch", async () => {
		const cwd = await tempDir();
		await writeFile(join(cwd, "existing.txt"), "before\n");
		await writeFile(join(cwd, "deleted.txt"), "delete\n");
		const result = await definition(cwd).execute(
			"patch-1",
			{ patch: PATCH },
			undefined,
			undefined,
			context("openai", "gpt-5-codex"),
		);

		expect(result).not.toMatchObject({ isError: true });
		expect(result.details).toEqual({
			changes: [
				{ op: "add", path: "added.txt" },
				{ op: "update", path: "existing.txt" },
				{ op: "delete", path: "deleted.txt" },
			],
		});
		expect(await readFile(join(cwd, "added.txt"), "utf8")).toBe("added\n");
		expect(await readFile(join(cwd, "existing.txt"), "utf8")).toBe("after\n");
		await expect(readFile(join(cwd, "deleted.txt"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("defers before parsing or mutating for an unsupported model", async () => {
		const cwd = await tempDir();
		await writeFile(join(cwd, "existing.txt"), "before\n");
		const result = await definition(cwd).execute(
			"patch-2",
			{ patch: "invalid" },
			undefined,
			undefined,
			context("anthropic", "claude"),
		);

		expect(result).toMatchObject({ details: { deferred: true } });
		expect(await readFile(join(cwd, "existing.txt"), "utf8")).toBe("before\n");
	});

	it("returns an error without mutation when project authority rejects", async () => {
		const cwd = await tempDir();
		await writeFile(join(cwd, "existing.txt"), "before\n");
		const result = await definition(cwd, false).execute(
			"patch-3",
			{ patch: PATCH },
			undefined,
			undefined,
			context("openai", "gpt-5"),
		);

		expect(result).toMatchObject({ isError: true });
		const text = result.content.find((part): part is { type: "text"; text: string } => part.type === "text");
		expect(text?.text).toBe("write denied");
		expect(await readFile(join(cwd, "existing.txt"), "utf8")).toBe("before\n");
	});

	it("does not commit an earlier section when a later section is invalid", async () => {
		const cwd = await tempDir();
		const result = await definition(cwd).execute(
			"patch-atomic-validation",
			{
				patch: `*** Begin Patch
*** Add File: made.ts
+export const made = true;
*** Update File: absent.ts
@@
-before
+after
*** End Patch`,
			},
			undefined,
			undefined,
			context("openai", "gpt-5-codex"),
		);

		expect(result).toMatchObject({ isError: true });
		await expect(readFile(join(cwd, "made.ts"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("does not commit any section when cancellation is already requested", async () => {
		const cwd = await tempDir();
		const controller = new AbortController();
		controller.abort();
		const result = await definition(cwd).execute(
			"patch-cancelled",
			{
				patch: `*** Begin Patch
*** Add File: made.ts
+export const made = true;
*** End Patch`,
			},
			controller.signal,
			undefined,
			context("openai", "gpt-5-codex"),
		);

		expect(result).toMatchObject({ isError: true });
		await expect(readFile(join(cwd, "made.ts"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("keeps parser and model gate deterministic", () => {
		expect(isApplyPatchModel({ provider: "openai", id: "other" })).toBe(true);
		expect(isApplyPatchModel({ provider: "custom", id: "codex-mini" })).toBe(true);
		expect(isApplyPatchModel({ provider: "anthropic", id: "claude" })).toBe(false);
		expect(() => parseApplyPatch("*** Begin Patch\n*** Update File: x\ninvalid\n*** End Patch")).toThrow(
		ApplyPatchError,
	);
	});

	it("renders width-safe call and result cards", () => {
		const cwd = "/project";
		const tool = definition(cwd);
		const theme = {
			fg: (_color: string, text: string) => text,
			bg: (_color: string, text: string) => text,
			bold: (text: string) => text,
		} as unknown as Theme;
		const call = tool.renderCall?.({ patch: PATCH }, theme, {} as never);
		const result = tool.renderResult?.(
			{
				content: [{ type: "text", text: "done" }],
				details: { changes: [{ op: "add", path: "added.txt" }] },
			},
			{} as never,
			theme,
			{ isError: false } as never,
		);

		for (const component of [call, result]) {
			for (const line of component?.render(12) ?? []) expect(visibleWidth(line)).toBeLessThanOrEqual(12);
		}
	});
});
