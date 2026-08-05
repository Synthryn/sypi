/**
 * sypi-doctor/probes-mcp — network domain: MCP server reachability, mirroring
 * sypi-mcp's classify order without importing that extension.
 */
import type { Profile } from "@synthryn/sypi-coding-agent/extension-api";
import type { Health, ProbeResult } from "./probes-shared.ts";

// ---------------------------------------------------------------------------
// MCP server reachability
// ---------------------------------------------------------------------------

export type McpState = "reachable" | "missing" | "remote" | "disabled" | "gated" | "malformed";

/** One MCP server row, mirroring sypi-mcp's classify order (never imports it). */
export interface McpRow {
  readonly name: string;
  readonly state: McpState;
  readonly note: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function classifyMcp(
  name: string,
  raw: unknown,
  activeProfileName: string,
  binaryExists: (binary: string) => boolean,
): McpRow {
  if (!isRecord(raw)) return { name, state: "malformed", note: "config is not an object" };
  if (raw["enabled"] === false) return { name, state: "disabled", note: "enabled:false" };
  const profiles = raw["profiles"];
  if (Array.isArray(profiles)) {
    const gate = profiles.filter((p): p is string => typeof p === "string");
    if (gate.length > 0 && !gate.includes(activeProfileName)) {
      return { name, state: "gated", note: `gated to ${gate.join(", ")}` };
    }
  }
  const command = raw["command"];
  if (typeof command === "string" && command !== "") {
    return binaryExists(command)
      ? { name, state: "reachable", note: `${command} on PATH` }
      : { name, state: "missing", note: `${command} not found on PATH` };
  }
  const url = raw["url"];
  if (typeof url === "string" && url !== "") {
    return { name, state: "remote", note: `${url} (not probed)` };
  }
  return { name, state: "malformed", note: 'missing "command" and "url"' };
}

export function mcpRows(
  profile: Profile | undefined,
  activeProfileName: string,
  binaryExists: (binary: string) => boolean,
): McpRow[] {
  const mcp = profile?.mcp;
  if (mcp === undefined) return [];
  return Object.entries(mcp)
    .map(([name, raw]) => classifyMcp(name, raw, activeProfileName, binaryExists))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

export function probeMcp(
  profile: Profile | undefined,
  activeProfileName: string,
  binaryExists: (binary: string) => boolean,
): ProbeResult {
  const rows = mcpRows(profile, activeProfileName, binaryExists);
  if (rows.length === 0) {
    return {
      id: "mcp",
      title: "MCP servers",
      health: "ok",
      summary: "none configured in the active profile",
      detail: [],
    };
  }
  const probed = rows.filter((r) => r.state === "reachable" || r.state === "missing");
  const reachable = rows.filter((r) => r.state === "reachable").length;
  const anyMissing = rows.some((r) => r.state === "missing");
  const anyMalformed = rows.some((r) => r.state === "malformed");
  const health: Health = anyMissing || anyMalformed ? "warn" : "ok";
  const summary =
    probed.length > 0
      ? `${reachable}/${probed.length} reachable`
      : `${rows.length} configured (none locally probable)`;
  return {
    id: "mcp",
    title: "MCP servers",
    health,
    summary,
    detail: rows.map((r) => {
      if (r.state === "missing")
        return `${r.name} — ${r.note} — next: install it or disable this MCP server`;
      if (r.state === "malformed")
        return `${r.name} — ${r.note} — next: add command or url, or remove it`;
      return `${r.name} — ${r.note}`;
    }),
  };
}
