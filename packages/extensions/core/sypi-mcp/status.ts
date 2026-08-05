/**
 * What `/mcp` shows: the board's rows in a TUI, the flat status dump
 * everywhere else. Both distinguish 0-configured from gated/disabled from
 * failed-to-start, so a server that never starts is never silently absent.
 */
import type { McpRow } from "./board.ts";
import type { McpState } from "./state.ts";
import type { InactiveReason } from "./validate.ts";

/** One-line explanation of why a configured server is inactive. */
function formatInactiveReason(reason: InactiveReason, activeName: string): string {
  switch (reason.kind) {
    case "disabled":
      return 'disabled ("enabled": false)';
    case "gated":
      return `gated — active profile "${activeName}" not in [${reason.profiles.join(", ")}]`;
    case "malformed":
      return `ignored — ${reason.detail}`;
  }
}

/**
 * The `/mcp` board's rows: one per configured server (connected,
 * failed-to-start, or inactive), sorted by name. `detail` carries the full
 * text (never truncated) shown in the board's hovered-row panel.
 */
export function buildServerRows(state: McpState): McpRow[] {
  const rows: McpRow[] = [];
  for (const conn of state.connections) {
    const detail = `${conn.tools.length} tool(s)`;
    rows.push({
      name: conn.server,
      status: "active",
      subtitle: detail,
      detail,
      ...(conn.transport !== undefined ? { transport: conn.transport } : {}),
      ...(conn.inheritEnv === true ? { inheritEnv: true } : {}),
    });
  }
  for (const server of state.failed) {
    rows.push({
      name: server.server,
      status: "failed",
      subtitle: server.error,
      detail: server.error,
      ...(server.transport !== undefined ? { transport: server.transport } : {}),
      ...(server.inheritEnv === true ? { inheritEnv: true } : {}),
    });
  }
  for (const server of state.inactive) {
    const reason = formatInactiveReason(server.reason, state.profileName);
    rows.push({ name: server.name, status: "inactive", subtitle: reason, detail: reason });
  }
  return rows.toSorted((a, b) => a.name.localeCompare(b.name));
}

/** Where new servers come from: the interactive add flow, no hand-edited JSON. */
function howToAddHint(profileName: string): string {
  return [
    "add a server from the /mcp board (press a) — no JSON to hand-edit",
    `servers are stored under "mcp" in sypi/profiles/${profileName}.json`,
  ].join("\n");
}

/**
 * Render the full `/mcp` status: active connections, configured-but-inactive
 * servers (with reason), failed-to-start servers (with error), and a how-to-add
 * hint. Distinguishes 0-configured from gated/disabled from failed-to-start.
 */
export function renderMcpStatus(state: McpState): string {
  const { profileName, connections, inactive, failed } = state;
  const totalConfigured = connections.length + inactive.length + failed.length;

  if (totalConfigured === 0) {
    return `mcp: no servers configured in profile "${profileName}".\n\n${howToAddHint(profileName)}`;
  }

  const sections: string[] = [`mcp — profile "${profileName}":`];

  if (connections.length > 0) {
    const lines = connections
      .toSorted((a, b) => a.server.localeCompare(b.server))
      .map((conn) => `  ${conn.server}: ${conn.tools.length} tool(s)`);
    sections.push("", `active (${connections.length}):`, ...lines);
  }

  if (inactive.length > 0) {
    const lines = inactive.map(
      (server) => `  ${server.name}: ${formatInactiveReason(server.reason, profileName)}`,
    );
    sections.push("", `inactive (${inactive.length}):`, ...lines);
  }

  if (failed.length > 0) {
    const lines = failed
      .toSorted((a, b) => a.server.localeCompare(b.server))
      .map((server) => `  ${server.server}: ${server.error}`);
    sections.push("", `failed to start (${failed.length}):`, ...lines);
  }

  sections.push(
    "",
    connections.length === 0
      ? howToAddHint(profileName)
      : "add or remove servers from the /mcp board (a add · d remove)",
  );

  return sections.join("\n");
}
