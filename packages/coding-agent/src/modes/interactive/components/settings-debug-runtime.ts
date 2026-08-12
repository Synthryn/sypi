import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import type { AgentSession } from "../../../core/agent-session.ts";
import type { AgentSessionRuntime } from "../../../core/agent-session-runtime.ts";
import { profileAuthPaths } from "../../../core/profile-auth.ts";
import type { SessionManager } from "../../../core/session-manager.ts";
import type { SettingsManager } from "../../../core/settings-manager.ts";
import { visibleWidth, type TUI } from "@synthryn/sypi-tui";
import { APP_NAME, getDebugLogPath, VERSION } from "../../../config.ts";
import {
  debugEnvironmentRows,
  type DebugSnapshotRow,
  type DebugSnapshotSection,
} from "./settings-debug.ts";
import {
  debugHealthRows,
  debugProvenanceSections,
  debugTraceRows,
} from "./settings-debug-diagnostics.ts";

export interface DebugRuntimeHost {
  readonly ui: TUI;
  readonly runtimeHost: AgentSessionRuntime;
  readonly session: AgentSession;
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;
}

function compactRuntimeValue(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim() || "empty";
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes)) return "unknown";
  const units = ["B", "KiB", "MiB", "GiB"] as const;
  let amount = Math.max(0, bytes);
  let unitIndex = 0;
  while (amount >= 1024 && unitIndex < units.length - 1) {
    amount /= 1024;
    unitIndex += 1;
  }
  const unit = units[unitIndex] ?? "B";
  return `${amount >= 10 || unitIndex === 0 ? amount.toFixed(0) : amount.toFixed(1)} ${unit}`;
}

function formatMilliseconds(milliseconds: number): string {
  return `${milliseconds.toFixed(2)} ms`;
}

function fileStatus(path: string): string {
  try {
    if (!existsSync(path)) return "missing";
    const stat = statSync(path);
    return stat.isDirectory() ? "directory" : formatBytes(stat.size);
  } catch (error: unknown) {
    const detail = error instanceof Error ? compactRuntimeValue(error.message) : String(error);
    return `unreadable · ${detail}`;
  }
}

function optionalBoolean(value: boolean | undefined): string {
  return value === undefined ? "unknown" : String(value);
}

function terminalColorMode(): string {
  const colorTerm = process.env["COLORTERM"]?.toLowerCase();
  const term = process.env["TERM"]?.toLowerCase() ?? "";
  if (process.env["NO_COLOR"] !== undefined) return "disabled by NO_COLOR";
  if (colorTerm === "truecolor" || colorTerm === "24bit") return "truecolor";
  if (term.includes("256color")) return "256-color";
  return "terminal default";
}

function messageRoleSummary(messages: readonly { readonly role: string }[]): string {
  const counts = new Map<string, number>();
  for (const message of messages) {
    counts.set(message.role, (counts.get(message.role) ?? 0) + 1);
  }
  if (counts.size === 0) return "none";
  return [...counts.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([role, count]) => `${role}=${count}`)
    .join(", ");
}

function processPerformanceRows(): readonly DebugSnapshotSection[] {
  const memory = process.memoryUsage();
  const cpu = process.cpuUsage();
  const resource = process.resourceUsage();
  return [
    {
      title: "performance",
      rows: [
        { label: "pid", value: String(process.pid) },
        { label: "uptime", value: `${process.uptime().toFixed(1)} s` },
        { label: "resident memory", value: formatBytes(memory.rss) },
        { label: "heap used", value: formatBytes(memory.heapUsed) },
        { label: "heap total", value: formatBytes(memory.heapTotal) },
        { label: "external memory", value: formatBytes(memory.external) },
        { label: "array buffers", value: formatBytes(memory.arrayBuffers) },
        { label: "cpu user", value: formatMilliseconds(cpu.user / 1000) },
        { label: "cpu system", value: formatMilliseconds(cpu.system / 1000) },
        { label: "max resident memory", value: formatBytes(resource.maxRSS * 1024) },
        { label: "filesystem reads", value: String(resource.fsRead) },
        { label: "filesystem writes", value: String(resource.fsWrite) },
        {
          label: "load average",
          value: loadavg()
            .map((load) => load.toFixed(2))
            .join(", "),
        },
      ],
    },
  ];
}

function diagnosticRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const rows: DebugSnapshotRow[] = [];
  for (const diagnostic of host.runtimeHost.diagnostics) {
    rows.push({
      label: `runtime · ${diagnostic.type}`,
      value: compactRuntimeValue(diagnostic.message),
      detail: "runtime creation diagnostic",
    });
  }

  try {
    const resourceLoader = host.runtimeHost.services.resourceLoader;
    const extensions = resourceLoader.getExtensions();
    for (const error of extensions.errors) {
      rows.push({
        label: "extension · load error",
        value: compactRuntimeValue(error.error),
        detail: error.path,
      });
    }
    const resourceDiagnostics = [
      ["skills", resourceLoader.getSkills().diagnostics] as const,
      ["prompts", resourceLoader.getPrompts().diagnostics] as const,
      ["themes", resourceLoader.getThemes().diagnostics] as const,
    ];
    for (const [source, diagnostics] of resourceDiagnostics) {
      for (const diagnostic of diagnostics) {
        rows.push({
          label: `${source} · ${diagnostic.type}`,
          value: compactRuntimeValue(diagnostic.message),
          ...(diagnostic.path === undefined ? {} : { detail: diagnostic.path }),
        });
      }
    }
  } catch (error: unknown) {
    rows.push({
      label: "resource inspection",
      value: "failed",
      detail: error instanceof Error ? compactRuntimeValue(error.message) : String(error),
    });
  }

  return [
    {
      title: "diagnostics",
      rows:
        rows.length === 0
          ? [
              {
                label: "status",
                value: "none",
                detail: "no non-fatal runtime, provider, or resource diagnostics were collected",
              },
            ]
          : rows,
    },
  ];
}

function renderMetrics(lines: readonly string[], width: number): readonly DebugSnapshotRow[] {
  const widths = lines.map((line) => visibleWidth(line));
  const maxWidth = Math.max(0, ...widths);
  const overflow = widths.filter((lineWidth) => lineWidth > width).length;
  const blank = widths.filter((lineWidth) => lineWidth === 0).length;
  return [
    { label: "viewport", value: `${width}x${lines.length}` },
    { label: "rendered lines", value: String(lines.length) },
    { label: "non-empty lines", value: String(lines.length - blank) },
    { label: "blank lines", value: String(blank) },
    { label: "max visible width", value: String(maxWidth) },
    {
      label: "overflow lines",
      value: String(overflow),
      detail:
        overflow === 0 ? "no line exceeds the current viewport" : "inspect long rows for clipping",
    },
  ];
}

export function debugRuntimeSections(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const globalSettings = host.settingsManager.getGlobalSettings();
  const projectSettings = host.settingsManager.getProjectSettings();
  const model = host.session.model;
  const modelRuntime = host.runtimeHost.services.modelRuntime;
  const providers = modelRuntime.getProviders();
  const availableModels = modelRuntime.getAvailableSnapshot();
  const profileContext = host.runtimeHost.profileContext;
  const agentDir = host.runtimeHost.services.agentDir;
  const profilePaths = profileAuthPaths(agentDir, profileContext.profileName);
  const activeTools = host.session.getActiveToolNames();
  const resourceLoader = host.runtimeHost.services.resourceLoader;
  const extensions = resourceLoader.getExtensions();
  const modelError = modelRuntime.getError();
  return [
    {
      title: "process",
      rows: [
        { label: "application", value: `${APP_NAME} ${VERSION}` },
        { label: "runtime", value: `${process.release.name} ${process.version}` },
        { label: "pid", value: String(process.pid) },
        { label: "platform", value: `${process.platform}/${process.arch}` },
        { label: "terminal", value: `${host.ui.terminal.columns}x${host.ui.terminal.rows}` },
        { label: "cwd", value: host.sessionManager.getCwd() },
        { label: "state directory", value: agentDir },
        { label: "uptime", value: `${process.uptime().toFixed(1)} s` },
      ],
    },
    {
      title: "terminal",
      rows: [
        { label: "size", value: `${host.ui.terminal.columns}x${host.ui.terminal.rows}` },
        { label: "stdin TTY", value: optionalBoolean(process.stdin.isTTY) },
        { label: "stdout TTY", value: optionalBoolean(process.stdout.isTTY) },
        { label: "stderr TTY", value: optionalBoolean(process.stderr.isTTY) },
        {
          label: "alternate screen",
          value: optionalBoolean(host.ui.terminal.supportsAlternateScreen),
        },
        { label: "Kitty keyboard", value: String(host.ui.terminal.kittyProtocolActive) },
        { label: "color mode", value: terminalColorMode() },
        { label: "TERM", value: process.env["TERM"] ?? "unset" },
        { label: "TERM_PROGRAM", value: process.env["TERM_PROGRAM"] ?? "unset" },
        { label: "COLORTERM", value: process.env["COLORTERM"] ?? "unset" },
        { label: "tmux", value: process.env["TMUX"] === undefined ? "false" : "true" },
      ],
    },
    {
      title: "session",
      rows: [
        { label: "session id", value: host.session.sessionId },
        { label: "session file", value: host.session.sessionFile ?? "ephemeral" },
        { label: "session name", value: host.session.sessionName ?? "unset" },
        { label: "profile", value: host.session.getActiveProfileName() },
        { label: "model", value: model === undefined ? "unset" : `${model.provider}/${model.id}` },
        { label: "thinking level", value: host.session.thinkingLevel },
        { label: "streaming", value: host.session.isStreaming ? "true" : "false" },
        { label: "idle", value: host.session.isIdle ? "true" : "false" },
        { label: "steering mode", value: host.session.steeringMode },
        { label: "follow-up mode", value: host.session.followUpMode },
        { label: "messages", value: String(host.session.messages.length) },
        { label: "message roles", value: messageRoleSummary(host.session.messages) },
        {
          label: "context snapshot",
          value:
            host.session.getContextRuntimeSnapshot() === undefined ? "not captured" : "captured",
        },
        { label: "tool-result ledger", value: String(host.session.getToolResultLedger().length) },
        { label: "retry attempt", value: String(host.session.retryAttempt) },
        { label: "compacting", value: host.session.isCompacting ? "true" : "false" },
      ],
    },
    {
      title: "providers",
      rows: [
        { label: "registered providers", value: String(providers.length) },
        {
          label: "configured providers",
          value: String(
            providers.filter((provider) => modelRuntime.hasConfiguredAuth(provider.id)).length,
          ),
        },
        { label: "available models", value: String(availableModels.length) },
        {
          label: "current model auth",
          value:
            model === undefined
              ? "no model"
              : modelRuntime.hasConfiguredAuth(model.provider)
                ? modelRuntime.isUsingOAuth(model.provider)
                  ? "oauth"
                  : "configured"
                : "not configured",
        },
        {
          label: "model errors",
          value: modelError === undefined ? "none" : compactRuntimeValue(modelError),
          detail: "catalog and availability errors reported by the model runtime",
        },
        ...providers.map((provider) => {
          const models = modelRuntime.getModels(provider.id);
          const available = availableModels.filter(
            (entry) => entry.provider === provider.id,
          ).length;
          const auth = modelRuntime.hasConfiguredAuth(provider.id)
            ? modelRuntime.isUsingOAuth(provider.id)
              ? "oauth"
              : "configured"
            : "not configured";
          return {
            label: provider.id,
            value: auth,
            detail: `${models.length} registered · ${available} available`,
          };
        }),
      ],
    },
    {
      title: "paths",
      rows: [
        { label: "agent directory", value: agentDir, detail: fileStatus(agentDir) },
        {
          label: "profile state",
          value: profileContext.stateRoot,
          detail: fileStatus(profileContext.stateRoot),
        },
        {
          label: "settings",
          value: join(agentDir, "settings.json"),
          detail: fileStatus(join(agentDir, "settings.json")),
        },
        {
          label: "profile auth",
          value: profilePaths.authPath,
          detail: fileStatus(profilePaths.authPath),
        },
        {
          label: "profile models",
          value: profilePaths.modelsPath,
          detail: fileStatus(profilePaths.modelsPath),
        },
        {
          label: "session directory",
          value: host.sessionManager.getSessionDir(),
          detail: fileStatus(host.sessionManager.getSessionDir()),
        },
        {
          label: "session file",
          value: host.session.sessionFile ?? "ephemeral",
          detail:
            host.session.sessionFile === undefined
              ? "session persistence is off"
              : fileStatus(host.session.sessionFile),
        },
        { label: "debug log", value: getDebugLogPath(), detail: fileStatus(getDebugLogPath()) },
      ],
    },
    {
      title: "tools",
      rows: [
        { label: "active tools", value: String(activeTools.length) },
        { label: "active tool names", value: activeTools.join(", ") || "none" },
        { label: "loaded extensions", value: String(extensions.extensions.length) },
        { label: "extension load errors", value: String(extensions.errors.length) },
        { label: "tool-result ledger", value: String(host.session.getToolResultLedger().length) },
        { label: "runtime generation", value: String(profileContext.runtimeGeneration) },
      ],
    },
    {
      title: "settings",
      rows: [
        { label: "global keys", value: String(Object.keys(globalSettings).length) },
        { label: "project keys", value: String(Object.keys(projectSettings).length) },
        {
          label: "project trusted",
          value: host.settingsManager.isProjectTrusted() ? "true" : "false",
        },
        { label: "debug mode", value: host.settingsManager.getDebugEnabled() ? "true" : "false" },
      ],
    },
    ...diagnosticRows(host),
    ...processPerformanceRows(),
    {
      title: "launch flags",
      rows: [
        {
          label: "SYPI_DEBUG",
          value: process.env["SYPI_DEBUG"] ?? "unset",
          detail: "truthy values enable debug mode for this launch",
        },
        {
          label: "SYPI_OFFLINE",
          value: process.env["SYPI_OFFLINE"] ?? "unset",
          detail: "startup network gate",
        },
        {
          label: "SYPI_TIMING",
          value: process.env["SYPI_TIMING"] ?? "unset",
          detail: "startup timing instrumentation; set before launch",
        },
        {
          label: "SYPI_PROFILE",
          value: process.env["SYPI_PROFILE"] ?? "unset",
          detail: "interactive profiler; set before launch",
        },
        {
          label: "SYPI_MOTION",
          value: process.env["SYPI_MOTION"] ?? "unset",
          detail: "motion override",
        },
        {
          label: "NO_MOTION",
          value: process.env["NO_MOTION"] ?? "unset",
          detail: "non-empty values force no motion",
        },
        {
          label: "SYPI_TUI_SAFE_MODE",
          value: process.env["SYPI_TUI_SAFE_MODE"] ?? "unset",
          detail: "disables alternate-screen startup when set to 1",
        },
        {
          label: "NO_COLOR",
          value: process.env["NO_COLOR"] ?? "unset",
          detail: "disables color hints when present",
        },
      ],
    },
  ];
}

export function debugRenderProbe(host: DebugRuntimeHost): readonly DebugSnapshotRow[] {
  const width = host.ui.terminal.columns;
  const started = performance.now();
  try {
    const allLines = host.ui.render(width);
    return [
      ...renderMetrics(allLines, width),
      { label: "terminal rows", value: String(host.ui.terminal.rows) },
      {
        label: "longest line index",
        value: String(
          allLines.reduce(
            (longest, line, index) =>
              visibleWidth(line) > visibleWidth(allLines[longest] ?? "") ? index : longest,
            0,
          ),
        ),
      },
      { label: "render duration", value: formatMilliseconds(performance.now() - started) },
    ];
  } catch (error: unknown) {
    return [
      {
        label: "status",
        value: "failed",
        detail: error instanceof Error ? compactRuntimeValue(error.message) : String(error),
      },
      { label: "render duration", value: formatMilliseconds(performance.now() - started) },
    ];
  }
}

function safeRuntimeSections(
  runtime: readonly DebugSnapshotSection[],
): readonly DebugSnapshotSection[] {
  return runtime
    .filter((section) => section.title !== "paths")
    .map((section) => ({
      title: section.title,
      rows: section.rows.filter(
        (row) =>
          !(
            (section.title === "process" && ["cwd", "state directory"].includes(row.label)) ||
            (section.title === "session" && ["session id", "session file"].includes(row.label))
          ),
      ),
    }));
}

function buildDebugReport(host: DebugRuntimeHost, includeSessionContent: boolean): string {
  const width = host.ui.terminal.columns;
  const height = host.ui.terminal.rows;
  const allLines = host.ui.render(width);
  const environment = debugEnvironmentRows(process.env);
  const runtime = debugRuntimeSections(host);
  const reportRuntime = includeSessionContent ? runtime : safeRuntimeSections(runtime);
  const metrics = renderMetrics(allLines, width);
  const health = debugHealthRows(host);
  const trace = debugTraceRows(host);
  const provenance = debugProvenanceSections(host);
  const debugData = [
    `sypi debug log ${new Date().toISOString()}`,
    `terminal: ${width}x${height}`,
    `rendered lines: ${allLines.length}`,
    "",
    "=== runtime snapshot ===",
    ...reportRuntime.flatMap((section) => [
      `[${section.title}]`,
      ...section.rows.map((row) => `${row.label}: ${row.value}`),
    ]),
    "",
    "=== environment variables (safe view) ===",
    ...environment.map((row) => `${row.name}=${row.displayValue}`),
    "",
    "=== health check ===",
    ...health.map((row) =>
      includeSessionContent || row.value !== "fail"
        ? `${row.label}: ${row.value}${row.detail === undefined ? "" : ` · ${row.detail}`}`
        : `${row.label}: ${row.value}`,
    ),
    "",
    "=== last-turn trace ===",
    ...trace.map(
      (row) => `${row.label}: ${row.value}${row.detail === undefined ? "" : ` · ${row.detail}`}`,
    ),
    "",
    "=== effective configuration ===",
    ...provenance.flatMap((section) => [
      `[${section.title}]`,
      ...section.rows.map(
        (row) => `${row.label}: ${row.value}${row.detail === undefined ? "" : ` · ${row.detail}`}`,
      ),
    ]),
    "",
    includeSessionContent
      ? "=== rendered lines with visible widths ==="
      : "=== rendered surface metrics ===",
    ...(includeSessionContent
      ? allLines.map((line, index) => {
          const escaped = JSON.stringify(line);
          return `[${index}] (w=${visibleWidth(line)}) ${escaped}`;
        })
      : metrics.map((row) => `${row.label}: ${row.value}`)),
    "",
    "=== agent messages (JSONL) ===",
    ...(includeSessionContent && host.settingsManager.getDebugEnabled()
      ? host.session.messages.map((message) => JSON.stringify(message))
      : ["omitted; safe reports exclude session messages; enable debug mode for full captures"]),
    "",
  ].join("\n");

  return debugData;
}

export function buildSafeDebugReport(host: DebugRuntimeHost): string {
  return buildDebugReport(host, false);
}

export function writeInteractiveDebugLog(host: DebugRuntimeHost): string {
  const debugLogPath = getDebugLogPath();
  const debugData = buildDebugReport(host, true);

  mkdirSync(dirname(debugLogPath), { recursive: true });
  writeFileSync(debugLogPath, debugData);
  return debugLogPath;
}
