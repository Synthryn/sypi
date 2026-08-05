/**
 * sypi-mcp/validate — warn-only outputSchema validation for MCP results.
 *
 * When a server declares an `outputSchema` and returns `structuredContent`, it
 * is checked against the schema, but deliberately WARN-ONLY: a mismatch surfaces
 * a note and the result still passes through untouched. An MCP `outputSchema`
 * is plain JSON Schema, which Typebox's `Check` validates directly — no
 * translation needed.
 */
import type { TSchema } from "typebox";
import { Check } from "typebox/value";

export type ServerConfig =
  | {
      transport: "stdio";
      name: string;
      command: string;
      args: string[];
      /** Extra vars for the server child, layered over the minimal safe base env. */
      env?: Record<string, string>;
      /** Opt into inheriting the full host process.env (default: minimal safe env only). */
      inheritEnv?: boolean;
    }
  | { transport: "http"; name: string; url: string };

export type InactiveReason =
  | { kind: "disabled" }
  | { kind: "gated"; profiles: string[] }
  | { kind: "malformed"; detail: string };

export interface InactiveServer {
  name: string;
  reason: InactiveReason;
}

export interface ClassifiedServers {
  active: ServerConfig[];
  inactive: InactiveServer[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === "string");
}

/**
 * Validate and classify configured MCP servers before any transport is opened.
 * `mcp` is the raw `mcp` block of the active profile (the host's effective
 * projection, read via `ctx.readScopedSettings("mcp")`).
 */
export function classifyServers(
  mcp: Readonly<Record<string, unknown>> | undefined,
  activeName: string,
): ClassifiedServers {
  const active: ServerConfig[] = [];
  const inactive: InactiveServer[] = [];
  for (const [name, raw] of Object.entries(mcp ?? {})) {
    if (!isRecord(raw)) {
      inactive.push({ name, reason: { kind: "malformed", detail: "config is not an object" } });
      continue;
    }
    if (raw["enabled"] === false) {
      inactive.push({ name, reason: { kind: "disabled" } });
      continue;
    }
    const profiles = stringArray(raw["profiles"]);
    if (profiles.length > 0 && !profiles.includes(activeName)) {
      inactive.push({ name, reason: { kind: "gated", profiles } });
      continue;
    }
    if (typeof raw["command"] === "string" && raw["command"] !== "") {
      const env = raw["env"];
      if (env !== undefined && !isStringRecord(env)) {
        inactive.push({
          name,
          reason: { kind: "malformed", detail: '"env" must map variable names to strings' },
        });
        continue;
      }
      const inheritEnv = raw["inheritEnv"];
      if (inheritEnv !== undefined && typeof inheritEnv !== "boolean") {
        inactive.push({
          name,
          reason: { kind: "malformed", detail: '"inheritEnv" must be a boolean' },
        });
        continue;
      }
      active.push({
        transport: "stdio",
        name,
        command: raw["command"],
        args: stringArray(raw["args"]),
        ...(env !== undefined ? { env } : {}),
        ...(inheritEnv === true ? { inheritEnv: true } : {}),
      });
      continue;
    }
    if (typeof raw["url"] === "string" && raw["url"] !== "") {
      active.push({ transport: "http", name, url: raw["url"] });
      continue;
    }
    inactive.push({ name, reason: { kind: "malformed", detail: 'missing "command" or "url"' } });
  }
  return {
    active: active.toSorted((a, b) => a.name.localeCompare(b.name)),
    inactive: inactive.toSorted((a, b) => a.name.localeCompare(b.name)),
  };
}

/**
 * Check `structured` against a server-declared `outputSchema`. Returns a
 * short human note describing the drift, or `undefined` when it conforms,
 * there's nothing to check, or the schema itself is unusable.
 */
export function outputSchemaDrift(outputSchema: unknown, structured: unknown): string | undefined {
  if (!isRecord(outputSchema)) return undefined;
  if (structured === undefined) return undefined;
  try {
    if (Check(outputSchema as TSchema, structured)) return undefined;
  } catch {
    return undefined; // unusable schema — warn-only never warns on our own failure
  }
  return "structuredContent did not match the server-declared outputSchema";
}
