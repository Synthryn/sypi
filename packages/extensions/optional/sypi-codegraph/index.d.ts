import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";

export interface CodeDefinition {
  readonly name: string;
  readonly kind: string;
  readonly file: string;
  readonly line: number;
  readonly endLine: number;
  readonly signature: string;
  readonly exported: boolean;
}

export interface CodeFileStat {
  readonly file: string;
  readonly size: number;
  readonly mtimeMs: number;
}

export interface CodeIndex {
  readonly defs: readonly CodeDefinition[];
  readonly refs: readonly { readonly name: string; readonly file: string; readonly line: number }[];
  readonly files: readonly string[];
  readonly fileStats: readonly CodeFileStat[];
  readonly builtAt: number;
}

export declare function buildIndex(
  files: ReadonlyMap<string, string>,
  now: number,
  fileStats?: ReadonlyMap<string, Pick<CodeFileStat, "size" | "mtimeMs">>,
): CodeIndex;
export declare function searchSymbols(
  index: CodeIndex,
  query: string,
  limit: number,
): readonly CodeDefinition[];
export declare function getIndex(cwd: string, now: number, refresh: boolean): CodeIndex;
export declare function clearIndexCache(): void;
export interface RepoMapResult {
  readonly text: string;
  readonly count: number;
  readonly truncated: boolean;
}
export declare function repoMap(
  index: CodeIndex,
  focus: readonly string[],
  budget: number,
): RepoMapResult;
export declare function autoIndexEnabled(
  ctx: Pick<ExtensionContext, "readScopedSettings">,
): boolean;
export default function codegraph(api: ExtensionAPI): void;
