import { parse } from "yaml";
import { type ExecutionEnv, type FileInfo, type Result, toError } from "./types.ts";

/** Split markdown front matter from its body, tolerating CRLF and files with no front matter. */
export function parseFrontmatter(
  content: string,
): Result<{ frontmatter: Record<string, unknown>; body: string }, Error> {
  try {
    const normalized = content.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    if (!normalized.startsWith("---"))
      return { ok: true, value: { frontmatter: {}, body: normalized } };
    const endIndex = normalized.indexOf("\n---", 3);
    if (endIndex === -1) return { ok: true, value: { frontmatter: {}, body: normalized } };
    const yamlString = normalized.slice(4, endIndex);
    const body = normalized.slice(endIndex + 4).trim();
    return { ok: true, value: { frontmatter: parse(yamlString) ?? {}, body } };
  } catch (error) {
    return { ok: false, error: toError(error) };
  }
}

/** Last segment of a path in the {@link ExecutionEnv} namespace, which is always slash-separated. */
export function basenameEnvPath(path: string): string {
  const normalized = path.replace(/\/+$/, "");
  const slashIndex = normalized.lastIndexOf("/");
  return slashIndex === -1 ? normalized : normalized.slice(slashIndex + 1);
}

/** Outcome of {@link resolveKind}. Both fields are absent when the path is simply missing. */
export interface ResolvedKind {
  /** Resolved entry kind, absent when the path is missing or is neither a file nor a directory. */
  kind?: "file" | "directory";
  /**
   * Set when resolution failed for a reason other than a missing path. Loaders turn this into their
   * own diagnostic so each keeps its own diagnostic code union.
   */
  failure?: { message: string; path: string };
}

/**
 * Resolve an entry to a file or directory, following the symlink once when the listing reported a
 * kind of its own (`symlink`, `other`) that says nothing about the target.
 */
export async function resolveKind(env: ExecutionEnv, info: FileInfo): Promise<ResolvedKind> {
  if (info.kind === "file" || info.kind === "directory") return { kind: info.kind };
  const canonicalPath = await env.canonicalPath(info.path);
  if (!canonicalPath.ok) {
    if (canonicalPath.error.code === "not_found") return {};
    return { failure: { message: canonicalPath.error.message, path: info.path } };
  }
  const target = await env.fileInfo(canonicalPath.value);
  if (!target.ok) {
    if (target.error.code === "not_found") return {};
    return { failure: { message: target.error.message, path: info.path } };
  }
  return target.value.kind === "file" || target.value.kind === "directory"
    ? { kind: target.value.kind }
    : {};
}
