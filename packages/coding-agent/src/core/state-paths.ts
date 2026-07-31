import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { join } from "node:path";

/** Stable directory key for state scoped to one absolute project path. */
export function projectStateKey(cwd: string): string {
	const absolutePath = resolve(cwd);
	const hash = createHash("sha256").update(absolutePath).digest("hex").slice(0, 8);
	const name = basename(absolutePath).replace(/[^a-zA-Z0-9._-]/g, "_");
	return `${name}-${hash}`;
}

/** Lazily create a per-project extension state directory below product state. */
export function projectStateDir(domain: string, cwd: string): string {
	if (!/^[a-z][a-z0-9-]*$/.test(domain)) {
		throw new Error("extension state domain must contain lowercase letters, digits, or hyphens");
	}
	const stateRoot = process.env["SYPI_CODING_AGENT_DIR"] || join(homedir(), ".sypi");
	const directory = join(stateRoot, domain, projectStateKey(cwd));
	mkdirSync(directory, { recursive: true });
	return directory;
}
