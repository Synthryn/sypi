/** Persisted JSONL permission rules behind injectable state and file reads. */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Check } from "typebox/value";
import { extensionStateDir } from "./state-paths.ts";
import { PERMISSION_RULE_SCHEMA, type PermissionRule } from "./permission-rules.ts";

const NAME = /^[a-z0-9][a-z0-9._-]{0,47}$/i;

export class PermissionRulesetError extends Error {
	override readonly name = "PermissionRulesetError";
}

export interface PermissionRulesetStoreOptions {
	readonly directory?: () => string;
	readonly readText?: (path: string) => string;
	readonly mtimeMs?: (path: string) => number;
}

function requireName(name: string): string {
	if (!NAME.test(name)) throw new Error(`invalid permission ruleset name ${JSON.stringify(name)}`);
	return name;
}

function defaultDirectory(): string {
	return extensionStateDir("permissions");
}

function parse(path: string, raw: string): PermissionRule[] {
	const rules: PermissionRule[] = [];
	for (const [index, line] of raw.split("\n").entries()) {
		const trimmed = line.trim();
		if (trimmed === "" || trimmed.startsWith("#")) continue;
		let value: unknown;
		try { value = JSON.parse(trimmed); } catch {
			throw new PermissionRulesetError(`permission ruleset "${path}" line ${index + 1} is invalid: expected valid JSON - fix or remove the line`);
		}
		if (!Check(PERMISSION_RULE_SCHEMA, value)) {
			throw new PermissionRulesetError(`permission ruleset "${path}" line ${index + 1} is invalid: expected a permission rule - fix or remove the line`);
		}
		rules.push(value);
	}
	return rules;
}

/** Fail-closed reader. Missing ruleset means empty policy; every other read error rejects. */
export class PermissionRulesetStore {
	readonly #directory: () => string;
	readonly #readText: (path: string) => string;
	readonly #mtimeMs: (path: string) => number;
	readonly #cache = new Map<string, { readonly mtimeMs: number; readonly rules: PermissionRule[] }>();

	constructor(options: PermissionRulesetStoreOptions = {}) {
		this.#directory = options.directory ?? defaultDirectory;
		this.#readText = options.readText ?? ((path) => readFileSync(path, "utf8"));
		this.#mtimeMs = options.mtimeMs ?? ((path) => statSync(path).mtimeMs);
	}

	path(name: string): string {
		return join(this.#directory(), `${requireName(name)}.jsonl`);
	}

	reset(): void {
		this.#cache.clear();
	}

	load(name: string): PermissionRule[] {
		const path = this.path(name);
		let mtimeMs: number;
		try { mtimeMs = this.#mtimeMs(path); } catch (error) {
			if (typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT") return [];
			throw new PermissionRulesetError(`permission ruleset "${path}" is unavailable: ${error instanceof Error ? error.message : "unreadable"} - restore or remove the ruleset`);
		}
		const cached = this.#cache.get(path);
		if (cached?.mtimeMs === mtimeMs) return [...cached.rules];
		let rules: PermissionRule[];
		try { rules = parse(path, this.#readText(path)); } catch (error) {
			if (error instanceof PermissionRulesetError) throw error;
			throw new PermissionRulesetError(`permission ruleset "${path}" is unavailable: ${error instanceof Error ? error.message : "unreadable"} - restore or remove the ruleset`);
		}
		this.#cache.set(path, { mtimeMs, rules });
		return [...rules];
	}
}
