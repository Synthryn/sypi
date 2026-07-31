import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	applyPatchTransaction,
	type PatchTransactionFs,
	reconcileModelToolPolicy,
} from "../src/core/tools/patch-transaction.ts";

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "sypi-patch-transaction-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("applyPatchTransaction", () => {
	it("applies a validated multi-file transaction", async () => {
		const cwd = await tempDir();
		await writeFile(join(cwd, "old.txt"), "old\n");
		await writeFile(join(cwd, "edit.txt"), "before\n");

		const changes = await applyPatchTransaction(
			[
				{ type: "add", path: "new.txt", content: "new\n" },
				{ type: "update", path: "edit.txt", update: (original) => original.replace("before", "after") },
				{ type: "delete", path: "old.txt", validate: (original) => expect(original).toBe("old\n") },
			],
			{ cwd },
		);

		expect(changes).toEqual([
			{ type: "add", path: "new.txt" },
			{ type: "update", path: "edit.txt" },
			{ type: "delete", path: "old.txt" },
		]);
		expect(await readFile(join(cwd, "new.txt"), "utf8")).toBe("new\n");
		expect(await readFile(join(cwd, "edit.txt"), "utf8")).toBe("after\n");
		await expect(readFile(join(cwd, "old.txt"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("validates every mutation before writing any file", async () => {
		const cwd = await tempDir();
		await expect(
			applyPatchTransaction(
				[
					{ type: "add", path: "new.txt", content: "new\n" },
					{ type: "update", path: "missing.txt", update: () => "nope\n" },
				],
				{ cwd },
			),
		).rejects.toThrow("does not exist");
		await expect(readFile(join(cwd, "new.txt"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("refuses a concurrent change after preparation without mutating any target", async () => {
		const cwd = await tempDir();
		const canonicalCwd = await realpath(cwd);
		const firstPath = join(canonicalCwd, "a.txt");
		const secondPath = join(canonicalCwd, "b.txt");
		const files = new Map<string, string>([
			[firstPath, "a0"],
			[secondPath, "b0"],
		]);
		let firstReads = 0;
		const writes: string[] = [];
		const fs: PatchTransactionFs = {
			exists: async (path) => files.has(path),
			read: async (path) => {
				if (path === firstPath && ++firstReads === 2) files.set(firstPath, "external");
				return files.get(path) ?? "";
			},
			write: async (path, content) => {
				writes.push(path);
				files.set(path, content);
			},
			remove: async (path) => {
				files.delete(path);
			},
		};

		await expect(
			applyPatchTransaction(
				[
					{ type: "update", path: "a.txt", update: () => "a1" },
					{ type: "update", path: "b.txt", update: () => "b1" },
				],
				{ cwd, fs },
			),
		).rejects.toThrow("a.txt");
		expect(writes).toEqual([]);
		expect(files).toEqual(
			new Map([
				[firstPath, "external"],
				[secondPath, "b0"],
			]),
		);
	});

	it("runs project authorization inside the transaction before mutation", async () => {
		const cwd = await tempDir();
		const path = join(cwd, "blocked.txt");
		await writeFile(path, "before\n");
		let authorizationCalls = 0;

		await expect(
			applyPatchTransaction([{ type: "update", path: "blocked.txt", update: () => "after\n" }], {
				cwd,
				projectWrite: {
					authority: {
						resolveTrust: () => ({ projectRoot: cwd, projectTrusted: false }),
						authorize: () => {
							authorizationCalls += 1;
							return { outcome: "reject", reason: "write denied" };
						},
					},
				},
			}),
		).rejects.toThrow("write denied");
		expect(authorizationCalls).toBe(1);
		expect(await readFile(path, "utf8")).toBe("before\n");
	});

	it("mutates the canonical target authorized for an internal symlink", async () => {
		const cwd = await tempDir();
		const actualDirectory = join(cwd, "actual");
		await mkdir(actualDirectory);
		const canonicalPath = join(await realpath(actualDirectory), "file.txt");
		await symlink(actualDirectory, join(cwd, "linked"), process.platform === "win32" ? "junction" : "dir");
		const files = new Map([[canonicalPath, "before\n"]]);
		const writes: string[] = [];
		const fs: PatchTransactionFs = {
			exists: async (path) => files.has(path),
			read: async (path) => files.get(path) ?? "",
			write: async (path, content) => {
				writes.push(path);
				files.set(path, content);
			},
			remove: async (path) => {
				files.delete(path);
			},
		};

		await applyPatchTransaction([{ type: "update", path: "linked/file.txt", update: () => "after\n" }], {
			cwd,
			fs,
			projectWrite: {
				authority: {
					resolveTrust: () => ({ projectRoot: cwd, projectTrusted: true }),
					authorize: () => ({ outcome: "allow" }),
				},
			},
		});

		expect(writes).toEqual([canonicalPath]);
		expect(files.get(canonicalPath)).toBe("after\n");
	});

	it("rolls back every attempted target when a write fails", async () => {
		const cwd = await tempDir();
		const canonicalCwd = await realpath(cwd);
		const files = new Map<string, string>([
			[join(canonicalCwd, "a.txt"), "a0"],
			[join(canonicalCwd, "b.txt"), "b0"],
		]);
		let failB = true;
		const fs: PatchTransactionFs = {
			exists: async (path) => files.has(path),
			read: async (path) => files.get(path) ?? "",
			write: async (path, content) => {
				files.set(path, content);
				if (path.endsWith("b.txt") && failB) {
					failB = false;
					throw new Error("disk full");
				}
			},
			remove: async (path) => {
				files.delete(path);
			},
		};

		await expect(
			applyPatchTransaction(
				[
					{ type: "update", path: "a.txt", update: () => "a1" },
					{ type: "update", path: "b.txt", update: () => "b1" },
				],
				{ cwd, fs },
			),
		).rejects.toThrow("disk full");
		expect(files).toEqual(
			new Map([
				[join(canonicalCwd, "a.txt"), "a0"],
				[join(canonicalCwd, "b.txt"), "b0"],
			]),
		);
	});

	it("rolls back a completed mutation when the signal aborts", async () => {
		const cwd = await tempDir();
		const path = join(await realpath(cwd), "a.txt");
		const files = new Map([[path, "a0"]]);
		const controller = new AbortController();
		let firstWrite = true;
		const fs: PatchTransactionFs = {
			exists: async (target) => files.has(target),
			read: async (target) => files.get(target) ?? "",
			write: async (target, content) => {
				files.set(target, content);
				if (firstWrite) {
					firstWrite = false;
					controller.abort();
				}
			},
			remove: async (target) => {
				files.delete(target);
			},
		};

		await expect(
			applyPatchTransaction([{ type: "update", path: "a.txt", update: () => "a1" }], {
				cwd,
				fs,
				signal: controller.signal,
			}),
		).rejects.toThrow("aborted");
		expect(files.get(path)).toBe("a0");
	});

	it("rejects duplicate normalized targets before filesystem access", async () => {
		const cwd = await tempDir();
		await expect(
			applyPatchTransaction(
				[
					{ type: "add", path: "a.txt", content: "a" },
					{ type: "add", path: "./a.txt", content: "b" },
				],
				{ cwd },
			),
		).rejects.toThrow("duplicate target paths");
	});

	it("mutates a canonical target when no project authority is supplied", async () => {
		const cwd = await tempDir();
		const actualDirectory = join(cwd, "actual");
		await mkdir(actualDirectory);
		const canonicalPath = join(await realpath(actualDirectory), "file.txt");
		await symlink(actualDirectory, join(cwd, "linked"), process.platform === "win32" ? "junction" : "dir");
		const files = new Map([[canonicalPath, "before\n"]]);
		const writes: string[] = [];
		const fs: PatchTransactionFs = {
			exists: async (path) => files.has(path),
			read: async (path) => files.get(path) ?? "",
			write: async (path, content) => {
				writes.push(path);
				files.set(path, content);
			},
			remove: async (path) => {
				files.delete(path);
			},
		};

		await applyPatchTransaction([{ type: "update", path: "linked/file.txt", update: () => "after\n" }], {
			cwd,
			fs,
		});

		expect(writes).toEqual([canonicalPath]);
		expect(files.get(canonicalPath)).toBe("after\n");
	});
});

describe("reconcileModelToolPolicy", () => {
	const policy = {
		toolName: "apply_patch",
		isAllowed: (model: { provider?: string } | undefined): boolean => model?.provider === "openai",
	};

	it("narrows any off-model active set", () => {
		expect(
			reconcileModelToolPolicy({
				activeTools: ["read", "apply_patch"],
				installedTools: undefined,
				model: { provider: "anthropic" },
				policy,
			}),
		).toEqual(["read"]);
	});

	it("widens only the active set previously installed by the policy owner", () => {
		expect(
			reconcileModelToolPolicy({
				activeTools: ["read"],
				installedTools: ["read"],
				model: { provider: "openai" },
				policy,
			}),
		).toEqual(["read", "apply_patch"]);
		expect(
			reconcileModelToolPolicy({
				activeTools: ["read"],
				installedTools: ["read", "grep"],
				model: { provider: "openai" },
				policy,
			}),
		).toBeUndefined();
	});
});
