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
  readonly fetch?: (url: string) => Promise<OptionalAstGrepFetchResponse>;
}

export interface OptionalAstGrepFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  arrayBuffer(): Promise<ArrayBuffer | ArrayBufferView>;
}

export const OPTIONAL_AST_GREP_TARGETS: Readonly<Record<string, OptionalAstGrepTarget>>;
export function optionalAstGrepPath(target?: string, root?: string): string | undefined;
export function installedOptionalAstGrep(target?: string, root?: string): string | undefined;
export function astGrepInstallRemedy(): string;
export function installOptionalAstGrep(
  options: OptionalAstGrepInstall,
): Promise<{ readonly ok: boolean; readonly message: string; readonly path?: string }>;
