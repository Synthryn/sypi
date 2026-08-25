import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";

export interface NightWindow {
  readonly start: number;
  readonly end: number;
}
export interface ScopeConfig {
  readonly readBeforeEdit: boolean;
  readonly scopeGuard: boolean;
  readonly blastRadius: boolean;
  readonly maxFiles: number;
  readonly maxLines: number;
  readonly night: NightWindow | false;
  readonly rateLimitMs: number;
}
export interface AllowedScope {
  readonly root: string;
  readonly allowed: ReadonlySet<string>;
}
export declare const DEFAULT_SCOPE_CONFIG: Readonly<ScopeConfig>;
export declare function readScopeConfig(
  ctx: Pick<ExtensionContext, "readScopedSettings">,
): ScopeConfig;
export declare function extractPathTokens(text: string): string[];
export declare function readAllowedPaths(cwd: string, entries: readonly unknown[]): AllowedScope;
export declare function inScope(relPath: string, allowed: ReadonlySet<string>): boolean;
export declare function isNight(now: Date, window: NightWindow | false): boolean;
export declare class RateLimiter {
  constructor(windowMs: number);
  allow(key: string, now: number): boolean;
}
export declare function registerScope(
  api: ExtensionAPI,
  deps?: { exists?(path: string): boolean; now?(): number },
): void;
export default function scope(api: ExtensionAPI): void;
