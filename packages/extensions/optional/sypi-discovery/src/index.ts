/**
 * sypi-discovery: import skills, MCP servers, slash commands, and tools from
 * other agent harnesses' config dirs (claude, codex, gemini, opencode,
 * cursor, windsurf, cline, copilot, vscode, root mcp.json). The pipeline runs
 * at session start; the /discovery command re-runs it on demand and reports
 * status. Hooks and extensions from foreign harnesses are detected and
 * counted but never executed or loaded, and TS/JS tool modules are reported
 * but not loaded in v1.
 *
 * Settings live in the profile `discovery` block under settings and
 * integrations. Disabled discovery performs no scanning. The `/discovery`
 * command and settings route remain live so the feature can be re-enabled.
 */
import { homedir } from "node:os";
import type { SelectItem } from "@synthryn/sypi-tui";
import {
  getAgentDir,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
} from "@synthryn/sypi-coding-agent/extension-api";
import { pickRow } from "./picker.ts";
import {
  DISCOVERY_KIND_NAMES,
  DISCOVERY_SOURCE_IDS,
  normalizeDiscoverySettings,
  sourceScopeOptions,
  sourceValueOf,
  updateAllowUntrusted,
  updateEnabled,
  updateKind,
  updateSource,
  type DiscoveryKind,
  type DiscoverySettings,
  type SourceScopeValue,
} from "./settings.ts";
import {
  applyDiscovery,
  clearFeeds,
  statusText,
  TRUST_WARNING,
  type DiscoveryStatus,
} from "./wiring.ts";

export {
  applyDiscovery,
  expandMarkdownArgs,
  splitArgs,
  statusText,
  TRUST_WARNING,
} from "./wiring.ts";
export { normalizeDiscoverySettings } from "./settings.ts";

/** Item count that actually gates the trust warning (the wired four kinds). */
function wiredCount(status: DiscoveryStatus): number {
  return ["skills", "mcp", "commands", "tools"].reduce(
    (total, kind) => total + (status.kinds[kind] ?? 0),
    0,
  );
}

// ── settings route rows ──

function buildRows(settings: DiscoverySettings): SelectItem[] {
  const rows: SelectItem[] = [
    { value: "enabled", label: "Enabled", description: settings.enabled ? "on" : "off" },
    {
      value: "allowUntrusted",
      label: "Allow untrusted",
      description: settings.allowUntrusted ? "on" : "off",
    },
  ];
  for (const kind of DISCOVERY_KIND_NAMES) {
    rows.push({
      value: `kind:${kind}`,
      label: `Kind: ${kind}`,
      description: settings.kinds[kind] === false ? "off" : "on",
    });
  }
  for (const source of DISCOVERY_SOURCE_IDS) {
    rows.push({
      value: `source:${source}`,
      label: `Source: ${source}`,
      description: sourceValueOf(settings.sources[source]),
    });
  }
  return rows;
}

function activeRow(settings: DiscoverySettings): number {
  const disabled =
    settings.kinds["skills"] === false &&
    settings.kinds["mcp"] === false &&
    settings.kinds["commands"] === false &&
    settings.kinds["tools"] === false;
  return disabled ? 0 : 1;
}

async function pickValue(
  ctx: ExtensionCommandContext,
  rowValue: string,
  settings: DiscoverySettings,
): Promise<string | undefined> {
  if (rowValue === "enabled" || rowValue === "allowUntrusted") {
    const current = rowValue === "enabled" ? settings.enabled : settings.allowUntrusted;
    const options = current ? ["off", "on"] : ["on", "off"];
    return pickRow(
      ctx,
      options.map((value) => ({ value, label: value })),
      `settings: discovery — ${rowValue}`,
      0,
    );
  }
  if (rowValue.startsWith("kind:")) {
    const current = settings.kinds[rowValue.slice(5) as DiscoveryKind] === false ? "off" : "on";
    const options = current === "on" ? ["off", "on"] : ["on", "off"];
    return pickRow(
      ctx,
      options.map((value) => ({ value, label: value })),
      `settings: discovery — ${rowValue.slice(5)}`,
      0,
    );
  }
  if (rowValue.startsWith("source:")) {
    const source = rowValue.slice(7);
    const options = sourceScopeOptions(source);
    return pickRow(
      ctx,
      options.map((value) => ({ value, label: value })),
      `settings: discovery — ${source}`,
      Math.max(0, options.indexOf(sourceValueOf(settings.sources[source]))),
    );
  }
  return undefined;
}

function applyRow(ctx: ExtensionCommandContext, rowValue: string, value: string): void {
  ctx.updateScopedSettings("discovery", (current) => {
    if (rowValue === "enabled") return updateEnabled(current, value === "on");
    if (rowValue === "allowUntrusted") return updateAllowUntrusted(current, value === "on");
    if (rowValue.startsWith("kind:")) {
      return updateKind(current, rowValue.slice(5) as DiscoveryKind, value === "on");
    }
    if (rowValue.startsWith("source:")) {
      return updateSource(current, rowValue.slice(7), value as SourceScopeValue);
    }
    return { ...current };
  });
}

async function openSettingsRoute(ctx: ExtensionCommandContext): Promise<void> {
  while (true) {
    const settings = normalizeDiscoverySettings(ctx.readScopedSettings("discovery"));
    const rows = buildRows(settings);
    const chosen = await pickRow(ctx, rows, "settings: discovery", activeRow(settings));
    if (chosen === undefined) return;
    const value = await pickValue(ctx, chosen, settings);
    if (value === undefined) return;
    applyRow(ctx, chosen, value);
  }
}

// ── command + wiring ──

const DISCOVERY_USAGE = "usage: /discovery [enable | disable | allow | deny | rescan | help]";

function reportStatus(ctx: ExtensionCommandContext, status: DiscoveryStatus): void {
  ctx.ui.notify(statusText(status), "info");
}

/**
 * Extension factory. `options.homeDir` is a test seam; the real default is
 * the OS home directory, matching the discovery scan contract.
 */
export function setup(api: ExtensionAPI, options: { homeDir?: string } = {}): void {
  const homeDir = options.homeDir ?? homedir();
  const agentDir = getAgentDir();

  const run = (ctx: ExtensionContext): DiscoveryStatus =>
    applyDiscovery(api, ctx, { homeDir, agentDir });

  api.registerSettingsRoute({
    id: "extension-discovery",
    category: "integrations",
    label: "External harness discovery",
    description: "Import skills, MCP servers, commands and tools from other agent harnesses",
    currentValue: () => {
      const settings = normalizeDiscoverySettings(api.readRegistrationScopedSettings("discovery"));
      return settings.enabled ? "enabled" : "disabled";
    },
    open: openSettingsRoute,
  });
  if (typeof api.registerSettingsRow === "function") {
    api.registerSettingsRow({
      id: "extension-discovery-enabled",
      tab: "integrations",
      group: "external discovery",
      label: "discovery scanning",
      description: "scan trusted external harness locations for skills, MCP, commands, and tools",
      currentValue: () =>
        String(normalizeDiscoverySettings(api.readRegistrationScopedSettings("discovery")).enabled),
      values: ["true", "false"],
      change: (value, ctx): void => {
        if (value === "true" || value === "false") {
          ctx.updateScopedSettings("discovery", (current) =>
            updateEnabled(current, value === "true"),
          );
        }
      },
    });
    api.registerSettingsRow({
      id: "extension-discovery-untrusted",
      tab: "integrations",
      group: "external discovery",
      label: "allow untrusted sources",
      description: "load discovered resources without the project-trust warning",
      currentValue: () =>
        String(
          normalizeDiscoverySettings(api.readRegistrationScopedSettings("discovery"))
            .allowUntrusted,
        ),
      values: ["true", "false"],
      change: (value, ctx): void => {
        if (value === "true" || value === "false") {
          ctx.updateScopedSettings("discovery", (current) =>
            updateAllowUntrusted(current, value === "true"),
          );
        }
      },
    });
    for (const kind of DISCOVERY_KIND_NAMES) {
      api.registerSettingsRow({
        id: `extension-discovery-kind-${kind}`,
        tab: "integrations",
        group: "discovery resource kinds",
        label: `import ${kind}`,
        description: `include ${kind} from the configured external harness sources`,
        currentValue: () =>
          String(
            normalizeDiscoverySettings(api.readRegistrationScopedSettings("discovery")).kinds[
              kind
            ] !== false,
          ),
        values: ["true", "false"],
        change: (value, ctx): void => {
          if (value === "true" || value === "false") {
            ctx.updateScopedSettings("discovery", (current) =>
              updateKind(current, kind, value === "true"),
            );
          }
        },
      });
    }
  }

  api.registerCommand("discovery", {
    description:
      "External harness discovery: status, and quick toggles (enable, disable, allow, deny, rescan)",
    handler: async (args, ctx): Promise<void> => {
      const word = args.trim().split(/\s+/)[0] ?? "";
      if (word === "disable") {
        ctx.updateScopedSettings("discovery", (current) => updateEnabled(current, false));
        clearFeeds();
        ctx.ui.notify(statusText({ ...run(ctx) }), "info");
        return;
      }
      if (word === "enable") {
        ctx.updateScopedSettings("discovery", (current) => updateEnabled(current, true));
      } else if (word === "allow") {
        ctx.updateScopedSettings("discovery", (current) => updateAllowUntrusted(current, true));
      } else if (word === "deny") {
        ctx.updateScopedSettings("discovery", (current) => updateAllowUntrusted(current, false));
      } else if (word !== "" && word !== "rescan" && word !== "help" && word !== "--help") {
        ctx.ui.notify(DISCOVERY_USAGE, "warning");
        return;
      }
      reportStatus(ctx, run(ctx));
    },
  });

  // Disabled at load: zero scanning — no session-start handler at all, so the
  // only live surface is the command + settings rows (re-enable path).
  if (normalizeDiscoverySettings(api.readRegistrationScopedSettings("discovery")).enabled) {
    api.on("session_start", (_event, ctx) => {
      const status = run(ctx);
      if (status.reason === "untrusted" && wiredCount(status) > 0) {
        ctx.ui.notify(TRUST_WARNING, "warning");
      }
    });
  }
}

export default function (api: ExtensionAPI): void {
  setup(api);
}
