/**
 * Extension-API range gate. An extension package declares the extension-API
 * versions it was built against; a package whose declared range excludes this
 * build is refused before its module is imported, with the remedy stated.
 *
 * Each extension is bound to its nearest package manifest. Missing, malformed,
 * unreadable, or incompatible declarations fail closed before module import.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { EXTENSION_API_VERSION } from "../extension-api.ts";
import { parseSypiPackageManifest } from "./package-manifest.ts";

const TWO_PART = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const COMPARATOR = /^(>=|<=|>|<|=)?(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

type TwoPart = readonly [major: bigint, minor: bigint];

function parseTwoPart(value: string): TwoPart | undefined {
	const m = TWO_PART.exec(value);
	const major = m?.[1];
	const minor = m?.[2];
	return major === undefined || minor === undefined ? undefined : [BigInt(major), BigInt(minor)];
}

function compareTwoPart(a: TwoPart, b: TwoPart): number {
	if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
	if (a[1] !== b[1]) return a[1] < b[1] ? -1 : 1;
	return 0;
}

function isValidExtensionApiRange(range: string): boolean {
	const terms = range
		.trim()
		.split(/\s+/u)
		.filter((term) => term !== "");
	return terms.length > 0 && terms.every((term) => COMPARATOR.test(term));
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
	if (target === undefined || !isValidExtensionApiRange(range)) return false;
	const terms = range
		.trim()
		.split(/\s+/u)
		.filter((t) => t !== "");
	if (terms.length === 0) return false;
	for (const term of terms) {
		const m = COMPARATOR.exec(term);
		if (m === null) return false;
		const major = m[2];
		const minor = m[3];
		if (major === undefined || minor === undefined) return false;
		const bound: TwoPart = [BigInt(major), BigInt(minor)];
		const order = compareTwoPart(target, bound);
		switch (m[1] ?? "=") {
			case ">=":
				if (order < 0) return false;
				break;
			case "<=":
				if (order > 0) return false;
				break;
			case ">":
				if (order <= 0) return false;
				break;
			case "<":
				if (order >= 0) return false;
				break;
			default:
				if (order !== 0) return false;
				break;
		}
	}
	return true;
}

type ExtensionApiDeclaration =
	| { readonly status: "declared"; readonly range: string }
	| { readonly status: "missing" }
	| { readonly status: "invalid" };

/** Owning-package declaration keyed by the directory lookup started from. */
const declaredCache = new Map<string, ExtensionApiDeclaration>();

export function clearExtensionApiCache(): void {
	declaredCache.clear();
}

function readDeclaration(packageJsonPath: string): ExtensionApiDeclaration {
	try {
		const parsed = parseSypiPackageManifest(readFileSync(packageJsonPath, "utf-8"));
		if (parsed.status === "absent") return { status: "missing" };
		if (parsed.status === "invalid") return { status: "invalid" };
		if (parsed.manifest.kind !== "extension") return { status: "missing" };
		return isValidExtensionApiRange(parsed.manifest.extensionApi)
			? { status: "declared", range: parsed.manifest.extensionApi }
			: { status: "invalid" };
	} catch {
		return { status: "invalid" };
	}
}

/**
 * The declaration from the nearest package manifest at or above `dir`.
 * Lookup stops at that manifest even when its declaration is absent or bad, so
 * an extension package cannot inherit compatibility from an unrelated parent.
 */
function extensionApiDeclaration(dir: string): ExtensionApiDeclaration {
	const cached = declaredCache.get(dir);
	if (cached !== undefined) return cached;

	const chain: string[] = [];
	let current = dir;
	let found: ExtensionApiDeclaration = { status: "missing" };
	for (;;) {
		chain.push(current);
		const manifest = join(current, "package.json");
		if (existsSync(manifest)) {
			found = readDeclaration(manifest);
			break;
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
	const declaration = extensionApiDeclaration(dirname(entryPath));
	if (declaration.status === "missing") {
		return `${name} does not declare sypi.extensionApi - update the extension package for this build`;
	}
	if (declaration.status === "invalid") {
		return `${name} has an invalid sypi.extensionApi declaration - set a supported major.minor range`;
	}
	if (satisfiesExtensionApi(EXTENSION_API_VERSION, declaration.range)) return undefined;
	return `${name} needs extension api ${declaration.range} but this build is ${EXTENSION_API_VERSION} - update the extension, or run a build in its range`;
}
