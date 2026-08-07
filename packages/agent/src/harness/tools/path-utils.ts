import type { ExecutionEnv } from "../types.ts";
import { getOrThrow } from "../types.ts";

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;
const NARROW_NO_BREAK_SPACE = "\u202F";

function normalizeToolPath(path: string): string {
  const normalized = path.replace(UNICODE_SPACES, " ");
  return normalized.startsWith("@") ? normalized.slice(1) : normalized;
}

export async function resolveToolPath(
  env: ExecutionEnv,
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  return getOrThrow(await env.absolutePath(normalizeToolPath(path), signal));
}

export async function resolveReadToolPath(
  env: ExecutionEnv,
  path: string,
  signal?: AbortSignal,
): Promise<string> {
  const resolved = await resolveToolPath(env, path, signal);
  // Models retype a path they were shown rather than echoing its bytes, and three substitutions
  // survive that round trip: macOS screenshot names carry U+202F before AM/PM where a plain space
  // gets typed, HFS+ and its successors store names decomposed (NFD) while the model emits the
  // composed form, and editors and chat clients rewrite ' to U+2019. Each variant below is that
  // same path as it may actually exist on disk.
  const variants = [
    resolved,
    resolved.replace(/ (AM|PM)\./gi, `${NARROW_NO_BREAK_SPACE}$1.`),
    resolved.normalize("NFD"),
    resolved.replace(/'/g, "\u2019"),
    resolved.normalize("NFD").replace(/'/g, "\u2019"),
  ];

  for (const variant of new Set(variants)) {
    if (getOrThrow(await env.exists(variant, signal))) return variant;
  }
  return resolved;
}
