/** Runtime version and stable types for independently installed extensions. */
export const EXTENSION_API_VERSION = "0.1";

const TWO_PART = /^(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const COMPARATOR = /^(>=|<=|>|<|=)?(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;

type TwoPart = readonly [major: bigint, minor: bigint];

function parseTwoPart(value: string): TwoPart | undefined {
	const match = TWO_PART.exec(value);
	const major = match?.[1];
	const minor = match?.[2];
	return major === undefined || minor === undefined ? undefined : [BigInt(major), BigInt(minor)];
}

function compareTwoPart(left: TwoPart, right: TwoPart): number {
	if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
	if (left[1] !== right[1]) return left[1] < right[1] ? -1 : 1;
	return 0;
}

/** Whether `range` uses the extension API's supported comparator grammar. */
export function isValidExtensionApiRange(range: string): boolean {
	const terms = range
		.trim()
		.split(/\s+/u)
		.filter((term) => term !== "");
	return terms.length > 0 && terms.every((term) => COMPARATOR.test(term));
}

/** Whether every comparator in `range` accepts `version`. */
export function satisfiesExtensionApi(version: string, range: string): boolean {
	const target = parseTwoPart(version);
	if (target === undefined || !isValidExtensionApiRange(range)) return false;
	const terms = range
		.trim()
		.split(/\s+/u)
		.filter((term) => term !== "");
	for (const term of terms) {
		const match = COMPARATOR.exec(term);
		const major = match?.[2];
		const minor = match?.[3];
		if (major === undefined || minor === undefined) return false;
		const order = compareTwoPart(target, [BigInt(major), BigInt(minor)]);
		switch (match?.[1] ?? "=") {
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

export { projectStateDir, projectStateKey } from "./core/state-paths.ts";
export { parseSypiPackageManifest } from "./core/package-manifest.ts";
export {
	ProjectWriteAuthorizationError,
	withAuthorizedProjectWrites,
	type AuthorizeProjectWriteOptions,
	type ProjectWriteAuthority,
	type ProjectWriteAuthorityRequest,
	type ProjectWriteAuthorityVerdict,
	type ProjectWriteTrust,
} from "./core/project-write-authority.ts";

export type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionContext,
	ExtensionFactory,
	ExtensionHandler,
} from "./core/extensions/types.ts";
export type { OverlayFactory, OverlayHost } from "./core/tui/overlay.ts";
export type {
	SypiExtensionManifest,
	SypiManifestIssue,
	SypiManifestResult,
	SypiPackageManifest,
	SypiProductManifest,
	SypiResourceManifest,
} from "./core/package-manifest.ts";

export interface UsageWindowSnapshot {
	readonly kind: "window";
	readonly name: string;
	readonly utilization: number;
	readonly peakUtilization: number;
	readonly rollovers: number;
	readonly resetsAt?: number;
	readonly stale: boolean;
	readonly expired: boolean;
}

export interface UsageLimitSnapshot {
	readonly kind: "limit";
	readonly name: string;
	readonly limit?: number;
	readonly remaining?: number;
	readonly remainingFraction?: number;
	readonly status?: string;
	readonly resetsAt?: number;
	readonly stale: boolean;
	readonly expired: boolean;
}

export type UsageSnapshotItem = UsageWindowSnapshot | UsageLimitSnapshot;

export interface UsageProviderSnapshot {
	readonly id: string;
	readonly label: string;
	readonly icon?: string;
	readonly observedAt: number;
	readonly blockedUntil?: number;
	readonly items: readonly UsageSnapshotItem[];
}

/** Storage-neutral usage data for footer and board consumers. */
export interface UsageSnapshot {
	readonly providers: readonly UsageProviderSnapshot[];
	readonly warnAt: number;
	readonly criticalAt: number;
	readonly freshnessMs: number;
}

export interface UsageSnapshotOptions {
	readonly refresh?: boolean;
}

export type UsageSnapshotReader = (options?: UsageSnapshotOptions) => Promise<UsageSnapshot>;

export type ProviderAuthMethod = "oauth" | "api-key" | "enterprise";

/** Credential-free declaration from the host's canonical provider catalog. */
export interface ProviderAuthCatalogEntry {
	readonly provider: string;
	readonly name: string;
	readonly preferredMethod: ProviderAuthMethod;
	readonly fallbackMethods: readonly ProviderAuthMethod[];
	readonly risk: string;
}

/** Credential state safe to expose outside the host. */
export interface ProviderAuthStatus {
	readonly provider: string;
	readonly configured: boolean;
	readonly method?: ProviderAuthMethod;
}

export type ProviderAuthRequest =
	| { readonly op: "catalog" }
	| { readonly op: "status"; readonly provider: string }
	| { readonly op: "authenticate"; readonly provider: string; readonly method?: ProviderAuthMethod }
	| { readonly op: "remove"; readonly provider: string };

export type ProviderAuthResult =
	| { readonly op: "catalog"; readonly providers: readonly ProviderAuthCatalogEntry[] }
	| { readonly op: "status"; readonly status: ProviderAuthStatus }
	| { readonly op: "authenticate"; readonly status: ProviderAuthStatus }
	| { readonly op: "remove"; readonly status: ProviderAuthStatus };

/** Host-executed provider authentication; credentials never cross this boundary. */
export type ProviderAuthHost = (request: ProviderAuthRequest) => Promise<ProviderAuthResult>;
