/**
 * Extension-API range gate. An extension package declares the extension-API
 * versions it was built against; a package whose declared range excludes this
 * build is refused before its module is imported, with the remedy stated.
 *
 * A package that declares nothing is not refused here. This fork inherits a
 * package ecosystem that predates the field, and refusing every package that
 * could not have known about it would break installs the user already has.
 * The missing declaration is refused where it can be refused fairly - at the
 * point an extension is installed into the sypi extension set.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Mirrors `EXTENSION_API_VERSION` in `core/spec.ts`, which mirrors
 * `spec/manifest.json`. The load path lives in the vendored tree and cannot
 * import the shared core, so the constant is copied and the spec checker
 * asserts the copy - never edit this alone.
 */
export const LOADER_EXTENSION_API_VERSION = "0.1";

/** Manifest key an extension package declares its supported range under. */
const MANIFEST_KEY = "extensionApi";

const TWO_PART = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const COMPARATOR = /^(>=|<=|>|<|=)?(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

const MINOR_SPACE = 1_000_000;

function ordinal(major: number, minor: number): number {
	return major * MINOR_SPACE + minor;
}

function parseTwoPart(value: string): number | undefined {
	const m = TWO_PART.exec(value);
	return m === null ? undefined : ordinal(Number(m[1]), Number(m[2]));
}

/**
 * Space-separated `major.minor` comparators that must all hold; a bare version
 * means `=`. Unparseable returns false — guessing what a malformed range meant
 * is how an extension loads against an API it was never checked against. Same
 * grammar as `satisfiesRange` in `core/spec.ts`, which the load path cannot
 * import; the boundary suite asserts the two agree.
 */
export function satisfiesExtensionApi(version: string, range: string): boolean {
	const target = parseTwoPart(version);
	if (target === undefined) return false;
	const terms = range
		.trim()
		.split(/\s+/u)
		.filter((t) => t !== "");
	if (terms.length === 0) return false;
	for (const term of terms) {
		const m = COMPARATOR.exec(term);
		if (m === null) return false;
		const bound = ordinal(Number(m[2]), Number(m[3]));
		switch (m[1] ?? "=") {
			case ">=":
				if (!(target >= bound)) return false;
				break;
			case "<=":
				if (!(target <= bound)) return false;
				break;
			case ">":
				if (!(target > bound)) return false;
				break;
			case "<":
				if (!(target < bound)) return false;
				break;
			default:
				if (target !== bound) return false;
				break;
		}
	}
	return true;
}

/** Declared range keyed by the directory the lookup started from. */
const declaredCache = new Map<string, string | undefined>();

export function clearExtensionApiCache(): void {
	declaredCache.clear();
}

function readDeclaredRange(packageJsonPath: string): string | undefined {
	try {
		const parsed: unknown = JSON.parse(readFileSync(packageJsonPath, "utf-8"));
		if (typeof parsed !== "object" || parsed === null) return undefined;
		const pi = (parsed as Record<string, unknown>)["pi"];
		if (typeof pi !== "object" || pi === null) return undefined;
		const declared = (pi as Record<string, unknown>)[MANIFEST_KEY];
		return typeof declared === "string" && declared.trim() !== "" ? declared : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The range declared by the nearest package manifest at or above `dir`, or
 * undefined when no manifest above it declares one. Walking up is what lets a
 * bundled extension inherit the product's own declaration while a separately
 * installed one carries its own.
 */
export function declaredExtensionApiRange(dir: string): string | undefined {
	const cached = declaredCache.get(dir);
	if (cached !== undefined || declaredCache.has(dir)) return cached;

	const chain: string[] = [];
	let current = dir;
	let found: string | undefined;
	for (;;) {
		chain.push(current);
		const manifest = join(current, "package.json");
		if (existsSync(manifest)) {
			const declared = readDeclaredRange(manifest);
			if (declared !== undefined) {
				found = declared;
				break;
			}
		}
		const parent = dirname(current);
		if (parent === current) break;
		current = parent;
	}
	for (const entry of chain) declaredCache.set(entry, found);
	return found;
}

/**
 * The refusal for an extension whose entry module sits at `entryPath`, or
 * undefined when it may load. `name` is the extension's display name.
 */
export function extensionApiRefusal(entryPath: string, name: string): string | undefined {
	const declared = declaredExtensionApiRange(dirname(entryPath));
	if (declared === undefined) return undefined;
	if (satisfiesExtensionApi(LOADER_EXTENSION_API_VERSION, declared)) return undefined;
	return `${name} needs extension api ${declared} but this build is ${LOADER_EXTENSION_API_VERSION} - update the extension, or run a build in its range`;
}
