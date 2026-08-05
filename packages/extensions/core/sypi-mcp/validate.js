import { Check } from "typebox/value";
function isRecord(value) {
  return typeof value === "object" && value !== null;
}
function stringArray(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}
/**
 * Validate and classify configured MCP servers before any transport is opened.
 * `mcp` is the raw `mcp` block of the active profile (the host's effective
 * projection, read via `ctx.readScopedSettings("mcp")`).
 */
export function classifyServers(mcp, activeName) {
  const active = [];
  const inactive = [];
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
      active.push({
        transport: "stdio",
        name,
        command: raw["command"],
        args: stringArray(raw["args"]),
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
export function outputSchemaDrift(outputSchema, structured) {
  if (!isRecord(outputSchema)) return undefined;
  if (structured === undefined) return undefined;
  try {
    if (Check(outputSchema, structured)) return undefined;
  } catch {
    return undefined; // unusable schema — warn-only never warns on our own failure
  }
  return "structuredContent did not match the server-declared outputSchema";
}
