import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentSession } from "../../../core/agent-session.ts";
import type { AgentSessionRuntime } from "../../../core/agent-session-runtime.ts";
import type { SessionManager } from "../../../core/session-manager.ts";
import type { SettingsManager } from "../../../core/settings-manager.ts";
import { visibleWidth, type TUI } from "@synthryn/sypi-tui";
import { APP_NAME, getDebugLogPath, VERSION } from "../../../config.ts";
import { debugEnvironmentRows, type DebugSnapshotSection } from "./settings-debug.ts";

export interface DebugRuntimeHost {
  readonly ui: TUI;
  readonly runtimeHost: AgentSessionRuntime;
  readonly session: AgentSession;
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;
}

export function debugRuntimeSections(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const globalSettings = host.settingsManager.getGlobalSettings();
  const projectSettings = host.settingsManager.getProjectSettings();
  const model = host.session.model;
  return [
    {
      title: "process",
      rows: [
        { label: "application", value: `${APP_NAME} ${VERSION}` },
        { label: "runtime", value: `${process.release.name} ${process.version}` },
        { label: "platform", value: `${process.platform}/${process.arch}` },
        { label: "terminal", value: `${host.ui.terminal.columns}x${host.ui.terminal.rows}` },
        { label: "cwd", value: host.sessionManager.getCwd() },
        { label: "state directory", value: host.runtimeHost.services.agentDir },
      ],
    },
    {
      title: "session",
      rows: [
        { label: "session id", value: host.session.sessionId },
        { label: "session file", value: host.session.sessionFile ?? "ephemeral" },
        { label: "profile", value: host.session.getActiveProfileName() },
        { label: "model", value: model === undefined ? "unset" : `${model.provider}/${model.id}` },
        { label: "thinking level", value: host.session.thinkingLevel },
        { label: "streaming", value: host.session.isStreaming ? "true" : "false" },
        { label: "messages", value: String(host.session.messages.length) },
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
      ],
    },
  ];
}

export function writeInteractiveDebugLog(host: DebugRuntimeHost): string {
  const width = host.ui.terminal.columns;
  const height = host.ui.terminal.rows;
  const allLines = host.ui.render(width);
  const environment = debugEnvironmentRows(process.env);
  const runtime = debugRuntimeSections(host);
  const debugLogPath = getDebugLogPath();
  const debugData = [
    `sypi debug log ${new Date().toISOString()}`,
    `terminal: ${width}x${height}`,
    `rendered lines: ${allLines.length}`,
    "",
    "=== runtime snapshot ===",
    ...runtime.flatMap((section) => [
      `[${section.title}]`,
      ...section.rows.map((row) => `${row.label}: ${row.value}`),
    ]),
    "",
    "=== environment variables (safe view) ===",
    ...environment.map((row) => `${row.name}=${row.displayValue}`),
    "",
    "=== rendered lines with visible widths ===",
    ...allLines.map((line, index) => {
      const escaped = JSON.stringify(line);
      return `[${index}] (w=${visibleWidth(line)}) ${escaped}`;
    }),
    "",
    "=== agent messages (JSONL) ===",
    ...(host.settingsManager.getDebugEnabled()
      ? host.session.messages.map((message) => JSON.stringify(message))
      : ["omitted; enable debug mode to include session messages"]),
    "",
  ].join("\n");

  mkdirSync(dirname(debugLogPath), { recursive: true });
  writeFileSync(debugLogPath, debugData);
  return debugLogPath;
}
