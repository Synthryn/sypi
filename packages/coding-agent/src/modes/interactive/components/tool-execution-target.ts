import type { ToolDefinition } from "../../../core/extensions/types.ts";
import type { ToolCardSpec } from "../../../core/tui/tool-card.ts";

// eslint-disable-next-line typescript/no-explicit-any -- renderer definitions vary by tool schema
export type AnyErasedToolDefinition = ToolDefinition<any, any>;

const GENERIC_TARGET_KEYS = [
  "path",
  "file_path",
  "command",
  "query",
  "url",
  "op",
  "name",
  "input",
] as const;

function compactTargetValue(value: string): string {
  const normalized = value.replace(/\s+/gu, " ").trim();
  return normalized.length > 160 ? `${normalized.slice(0, 157)}…` : normalized;
}

export function genericToolTarget(args: unknown): string {
  if (typeof args === "string") return args.replace(/\s+/gu, " ").trim();
  if (typeof args !== "object" || args === null || Array.isArray(args)) {
    if (args === undefined || args === null) return "";
    if (typeof args === "number" || typeof args === "boolean" || typeof args === "bigint") {
      return String(args);
    }
    return Array.isArray(args) ? `${args.length} values` : "";
  }

  const record = args as Record<string, unknown>;
  const patch = record["patch"];
  if (typeof patch === "string" && patch.trim() !== "") {
    const paths = [...patch.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gmu)].map((match) =>
      match[1]?.trim(),
    );
    const shownPaths = paths.filter((path): path is string => path !== undefined).slice(0, 2);
    if (shownPaths.length > 0) {
      const suffix =
        paths.length > shownPaths.length ? ` +${paths.length - shownPaths.length}` : "";
      return `patch · ${shownPaths.join(", ")}${suffix}`;
    }
    return "patch";
  }
  const fields: string[] = [];
  const seen = new Set<string>();
  for (const key of GENERIC_TARGET_KEYS) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") {
      const normalized = compactTargetValue(value);
      fields.push(
        key === "op"
          ? `${key}:${normalized}`
          : key === "command"
            ? normalized
            : `${key}=${normalized}`,
      );
      seen.add(key);
    } else if (typeof value === "number" || typeof value === "boolean") {
      fields.push(`${key}=${String(value)}`);
      seen.add(key);
    }
  }
  for (const [key, value] of Object.entries(record)) {
    if (seen.has(key) || fields.length >= 4) continue;
    if (typeof value === "string" && value.trim() !== "") {
      fields.push(`${key}=${compactTargetValue(value)}`);
      seen.add(key);
    } else if (Array.isArray(value)) {
      fields.push(`${key}=${value.length} items`);
      seen.add(key);
    } else if (typeof value === "number" || typeof value === "boolean") {
      fields.push(`${key}=${String(value)}`);
      seen.add(key);
    }
  }
  return fields.join(" · ");
}

export function definitionCardSpec(
  definition: AnyErasedToolDefinition | undefined,
): ToolCardSpec | undefined {
  if (definition === undefined || typeof definition !== "object") return undefined;
  const candidate = (definition as unknown as { readonly spec?: unknown }).spec;
  if (typeof candidate !== "object" || candidate === null) return undefined;
  const record = candidate as Record<string, unknown>;
  return typeof record["target"] === "function" &&
    typeof record["summarize"] === "function" &&
    typeof record["expand"] === "function"
    ? (candidate as ToolCardSpec)
    : undefined;
}
