import { loadavg } from "node:os";
import { readAuditLog } from "../../../core/audit-log.ts";
import { readSubagentUsage } from "../../../core/tui/statusline/session-entries.ts";
import type { DebugSnapshotRow, DebugSnapshotSection } from "./settings-debug.ts";
import {
  compactRuntimeValue,
  countSummary,
  formatBytes,
  formatMilliseconds,
  type DebugRuntimeHost,
} from "./settings-debug-runtime-shared.ts";

export function auditRows(): readonly DebugSnapshotSection[] {
  const records = readAuditLog();
  const kinds = new Map<string, number>();
  const verdicts = new Map<string, number>();
  for (const record of records) {
    kinds.set(record.kind, (kinds.get(record.kind) ?? 0) + 1);
    if (record.kind === "gate")
      verdicts.set(record.verdict, (verdicts.get(record.verdict) ?? 0) + 1);
  }
  const last = records.at(-1);
  return [
    {
      title: "audit",
      rows: [
        { label: "records", value: String(records.length) },
        {
          label: "record kinds",
          value: countSummary(kinds),
        },
        {
          label: "gate verdicts",
          value:
            verdicts.size === 0
              ? "none"
              : [...verdicts.entries()].map(([verdict, count]) => `${verdict}=${count}`).join(", "),
        },
        { label: "latest record", value: last?.at ?? "none" },
        {
          label: "exec records",
          value: String(records.filter((record) => record.kind.startsWith("exec")).length),
        },
        {
          label: "provider registrations",
          value: String(records.filter((record) => record.kind === "provider_register").length),
        },
        {
          label: "provider hooks",
          value: String(records.filter((record) => record.kind === "provider_hook").length),
        },
        {
          label: "posture changes",
          value: String(records.filter((record) => record.kind === "posture").length),
        },
        {
          label: "raw details",
          value: "not displayed",
          detail: "commands, paths, URLs, and reasons stay out of this overview",
        },
      ],
    },
  ];
}

export function networkRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const modelRuntime = host.runtimeHost.services.modelRuntime;
  const model = host.session.model;
  const proxy = host.settingsManager.getHttpProxy();
  const modelError = modelRuntime.getError();
  return [
    {
      title: "network",
      rows: [
        { label: "transport", value: host.settingsManager.getTransport() },
        {
          label: "offline gate",
          value: process.env["SYPI_OFFLINE"] === undefined ? "open" : "closed",
        },
        {
          label: "HTTP proxy",
          value: proxy === undefined ? "not configured" : "configured · masked",
        },
        { label: "HTTP idle timeout", value: `${host.settingsManager.getHttpIdleTimeoutMs()} ms` },
        {
          label: "WebSocket connect timeout",
          value: String(host.settingsManager.getWebSocketConnectTimeoutMs() ?? "default"),
        },
        { label: "current provider", value: model?.provider ?? "unset" },
        { label: "current model", value: model?.id ?? "unset" },
        {
          label: "model catalog error",
          value: modelError === undefined ? "none" : compactRuntimeValue(modelError),
        },
        { label: "available models", value: String(modelRuntime.getAvailableSnapshot().length) },
        {
          label: "configured providers",
          value: String(
            modelRuntime
              .getProviders()
              .filter((provider) => modelRuntime.hasConfiguredAuth(provider.id)).length,
          ),
        },
      ],
    },
  ];
}

export function subagentRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const entries = host.sessionManager.getEntries();
  const usage = readSubagentUsage(entries, Date.now());
  let activeAgent = "none";
  for (const entry of entries) {
    if (entry.type !== "custom" || entry.customType !== "sypi.subagents.active") continue;
    const data = entry.data;
    if (typeof data !== "object" || data === null || Array.isArray(data)) continue;
    const name = (data as Record<string, unknown>)["name"];
    if (typeof name === "string" && name !== "") activeAgent = name;
  }
  return [
    {
      title: "subagents",
      rows: [
        { label: "active agent", value: activeAgent },
        { label: "active workers", value: String(usage.active ?? "unknown") },
        {
          label: "worker throughput",
          value: usage.tps === undefined ? "unknown" : `${usage.tps.toFixed(1)} tok/s`,
        },
        {
          label: "usage heartbeat",
          value: entries.some(
            (entry) => entry.type === "custom" && entry.customType === "sypi.subagents.usage",
          )
            ? "present"
            : "none",
        },
        {
          label: "completion records",
          value: String(
            entries.filter(
              (entry) => entry.type === "custom" && entry.customType === "sypi.subagents.complete",
            ).length,
          ),
        },
      ],
    },
  ];
}

export function lifecycleRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const trace = host.session.getDebugTraceHistory();
  const statuses = new Map<string, number>();
  const labels = new Map<string, number>();
  for (const entry of trace) {
    statuses.set(entry.status, (statuses.get(entry.status) ?? 0) + 1);
    const family = entry.label.split(" · ", 1)[0] ?? entry.label;
    labels.set(family, (labels.get(family) ?? 0) + 1);
  }
  return [
    {
      title: "lifecycle",
      rows: [
        { label: "retained events", value: String(trace.length) },
        {
          label: "event statuses",
          value:
            statuses.size === 0
              ? "none"
              : [...statuses.entries()].map(([status, count]) => `${status}=${count}`).join(", "),
        },
        {
          label: "event families",
          value:
            labels.size === 0
              ? "none"
              : [...labels.entries()].map(([label, count]) => `${label}=${count}`).join(", "),
        },
        {
          label: "errors",
          value: String(trace.filter((entry) => entry.status === "error").length),
        },
        {
          label: "warnings",
          value: String(trace.filter((entry) => entry.status === "warn").length),
        },
        {
          label: "active events",
          value: String(trace.filter((entry) => entry.status === "active").length),
        },
        { label: "latest event", value: trace[0]?.label ?? "none" },
        {
          label: "retention policy",
          value: "bounded",
          detail: "current-turn and cross-turn content-free histories use separate in-memory caps",
        },
      ],
    },
  ];
}

export function recoveryRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const extensions = host.runtimeHost.services.resourceLoader.getExtensions();
  const resourceDiagnosticCount =
    host.runtimeHost.services.resourceLoader.getSkills().diagnostics.length +
    host.runtimeHost.services.resourceLoader.getPrompts().diagnostics.length +
    host.runtimeHost.services.resourceLoader.getThemes().diagnostics.length;
  const settingsErrors = host.settingsManager.getSettingsErrors().length;
  const modelError = host.runtimeHost.services.modelRuntime.getError();
  const nextStep =
    settingsErrors > 0
      ? "repair settings, then refresh"
      : modelError !== undefined
        ? "inspect network posture and provider readiness"
        : host.session.model === undefined
          ? "select an authenticated model"
          : extensions.errors.length > 0 || resourceDiagnosticCount > 0
            ? "inspect startup diagnostics"
            : "no immediate blocker detected";
  return [
    {
      title: "recovery",
      rows: [
        { label: "next diagnostic step", value: nextStep },
        { label: "settings errors", value: String(settingsErrors) },
        {
          label: "model fallback message",
          value:
            host.runtimeHost.modelFallbackMessage === undefined
              ? "none"
              : "present · content hidden",
        },
        { label: "retry attempt", value: String(host.session.retryAttempt) },
        { label: "compaction active", value: String(host.session.isCompacting) },
        { label: "extension errors", value: String(extensions.errors.length) },
        { label: "resource diagnostics", value: String(resourceDiagnosticCount) },
        { label: "safe report", value: "available" },
        {
          label: "full capture",
          value: host.settingsManager.getDebugEnabled() ? "enabled" : "disabled",
        },
      ],
    },
  ];
}

export function processPerformanceRows(): readonly DebugSnapshotSection[] {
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

export function diagnosticRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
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

function runtimeLogTimestamp(timestamp: number): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? String(timestamp) : date.toISOString();
}

export function runtimeLogRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const entries = host.runtimeHost.runtimeLog.snapshot().toReversed();
  return [
    {
      title: "runtime log",
      rows:
        entries.length === 0
          ? [
              {
                label: "status",
                value: "empty",
                detail: "no recoverable runtime notices were recorded in this session",
              },
            ]
          : entries.map((entry) => ({
              label: `${entry.sequence} · ${entry.level} · ${entry.source}`,
              value: compactRuntimeValue(entry.message),
              detail:
                entry.detail === undefined
                  ? runtimeLogTimestamp(entry.timestamp)
                  : `${runtimeLogTimestamp(entry.timestamp)}\n${entry.detail}`,
            })),
    },
  ];
}
