import { createHash } from "node:crypto";
import { basename, resolve } from "node:path";

/** Stable directory key for state scoped to one absolute project path. */
export function projectStateKey(cwd: string): string {
	const absolutePath = resolve(cwd);
	const hash = createHash("sha256").update(absolutePath).digest("hex").slice(0, 8);
	const name = basename(absolutePath).replace(/[^a-zA-Z0-9._-]/g, "_");
	return `${name}-${hash}`;
}
