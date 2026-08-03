import type { PathMetadata } from "./package-manager.ts";

export type SourceScope = "user" | "project" | "temporary";
export type SourceOrigin = "package" | "top-level";

export interface SourceInfo {
  path: string;
  source: string;
  scope: SourceScope;
  origin: SourceOrigin;
  baseDir?: string;
}

export function createSourceInfo(path: string, metadata: PathMetadata): SourceInfo {
  const info: SourceInfo = {
    path,
    source: metadata.source,
    scope: metadata.scope,
    origin: metadata.origin,
  };
  if (metadata.baseDir !== undefined) info.baseDir = metadata.baseDir;
  return info;
}

export function createSyntheticSourceInfo(
  path: string,
  options: {
    source: string;
    scope?: SourceScope;
    origin?: SourceOrigin;
    baseDir?: string;
  },
): SourceInfo {
  const info: SourceInfo = {
    path,
    source: options.source,
    scope: options.scope ?? "temporary",
    origin: options.origin ?? "top-level",
  };
  if (options.baseDir !== undefined) info.baseDir = options.baseDir;
  return info;
}
