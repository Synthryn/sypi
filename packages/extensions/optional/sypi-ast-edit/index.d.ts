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

export type SgRunner = (
  args: readonly string[],
  signal: AbortSignal | undefined,
  ctx: AstEditContext,
) => Promise<SgRunResult>;

export const DEFAULT_CONFIG: Readonly<AstEditConfig>;
export function readAstEditConfig(ctx: AstEditContext): AstEditConfig;
export function buildSgArgs(op: AstEditOp, params: SgArgsParams): string[];
export function parseSgMatches(stdout: string): SgMatch[];
export function buildAstEdit(deps: { readonly run: SgRunner }): (api: AstEditApi) => void;
export function sgRunner(api: AstEditApi, resolve?: () => Promise<string | undefined>): SgRunner;
export default function astEdit(api: AstEditApi): void;
