export type AstEditOp = "search" | "preview" | "apply";

export interface AstEditConfig {
  readonly sgTimeoutMs: number;
}

export interface SgArgsParams {
  readonly pattern: string;
  readonly rewrite?: string;
  readonly lang?: string;
  readonly paths?: readonly string[];
  readonly globs?: readonly string[];
}

export interface SgRunResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}

export interface SgMatch {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly text: string;
  readonly replacement?: string;
}

export interface AstEditContext {
  readonly cwd: string;
  isProjectTrusted(): boolean;
  readScopedSettings(name: string): Readonly<Record<string, unknown>> | undefined;
}

export interface AstEditApi {
  registerTool(definition: unknown): void;
  registerCommand(name: string, definition: unknown): void;
  exec(
    command: string,
    args: readonly string[],
    options: { readonly signal?: AbortSignal; readonly timeout: number },
  ): Promise<SgRunResult>;
}

export interface OptionalAstGrepTarget {
  readonly version: string;
  readonly asset: string;
  readonly sha256: string;
}

export interface OptionalAstGrepInstall {
  readonly accepted: boolean;
  readonly target?: string;
  readonly root?: string;
  readonly contract?: OptionalAstGrepTarget;
  readonly fetch?: typeof fetch;
}

export type SgRunner = (
  args: readonly string[],
  signal: AbortSignal | undefined,
  ctx: AstEditContext,
) => Promise<SgRunResult>;

export const DEFAULT_CONFIG: Readonly<AstEditConfig>;
export function readAstEditConfig(ctx: AstEditContext): AstEditConfig;
export function buildSgArgs(op: AstEditOp, params: SgArgsParams): string[];
export function parseSgMatches(stdout: string): SgMatch[];
export function buildAstEdit(deps: { readonly run: SgRunner }): (pi: AstEditApi) => void;
export function sgRunner(pi: AstEditApi, resolve?: () => Promise<string | undefined>): SgRunner;
export const OPTIONAL_AST_GREP_TARGETS: Readonly<Record<string, OptionalAstGrepTarget>>;
export function optionalAstGrepPath(target?: string, root?: string): string | undefined;
export function installedOptionalAstGrep(target?: string, root?: string): string | undefined;
export function astGrepInstallRemedy(): string;
export function installOptionalAstGrep(
  options: OptionalAstGrepInstall,
): Promise<{ readonly ok: boolean; readonly message: string; readonly path?: string }>;
export default function astEdit(pi: AstEditApi): void;
