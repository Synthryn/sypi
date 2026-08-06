export interface DigestConfig {
  readonly gitTimeoutMs: number;
  readonly maxShown: number;
  readonly subjectMax: number;
}

export interface DigestCommit {
  readonly hash: string;
  readonly subject: string;
}

export interface DigestState {
  readonly lastCommit: string;
  readonly lastSeenAt: number;
}

export interface DigestContext {
  readonly cwd: string;
  readonly ui: { notify(message: string, level?: "info" | "warning" | "error"): void };
  readScopedSettings(name: string): Readonly<Record<string, unknown>> | undefined;
}

export interface DigestApi {
  on(event: "session_start", handler: (event: unknown, ctx: DigestContext) => Promise<void>): void;
  exec(
    command: string,
    args: readonly string[],
    options: { readonly timeout: number },
  ): Promise<{ readonly code: number; readonly stdout: string }>;
}

export const DEFAULT_CONFIG: Readonly<DigestConfig>;
export function readDigestConfig(ctx: DigestContext): DigestConfig;
export function digestStatePath(cwd: string): string;
export function readDigestState(path: string): DigestState | undefined;
export function writeDigestState(path: string, state: DigestState): void;
export function parseGitLog(output: string): DigestCommit[];
export function formatDigest(
  commits: readonly DigestCommit[],
  count: number,
  config: DigestConfig,
): string;
export function runDigest(api: DigestApi, ctx: DigestContext): Promise<void>;
export function registerDigest(api: DigestApi): void;
export default function digest(api: DigestApi): void;
