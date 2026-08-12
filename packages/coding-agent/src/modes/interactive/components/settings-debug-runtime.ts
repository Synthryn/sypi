import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { basename, dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import type { AgentSession } from "../../../core/agent-session.ts";
import type { AgentSessionRuntime } from "../../../core/agent-session-runtime.ts";
import { computeCacheWaste } from "../../../core/cache-stats.ts";
import { contextFillLevel, contextFillPercent } from "../../../core/context-fill.ts";
import { readAuditLog } from "../../../core/audit-log.ts";
import { profileAuthPaths } from "../../../core/profile-auth.ts";
import type { SessionManager } from "../../../core/session-manager.ts";
import { readSubagentUsage } from "../../../core/tui/statusline/session-entries.ts";
import type { SettingsManager } from "../../../core/settings-manager.ts";
import { readToolResultLimits } from "../../../core/tool-results.ts";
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

function listSummary(values: readonly string[], limit = 20): string {
  if (values.length === 0) return "none";
  const sorted = [...new Set(values)].toSorted((left, right) => left.localeCompare(right));
  const shown = sorted.slice(0, limit);
  const omitted = sorted.length - shown.length;
  return `${shown.join(", ") || "none"}${omitted > 0 ? ` · ${omitted} more` : ""}`;
}

function entryTypeSummary(entries: readonly { readonly type: string }[]): string {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.type, (counts.get(entry.type) ?? 0) + 1);
  return countSummary(counts);
}

function countSummary(counts: ReadonlyMap<string, number>): string {
  if (counts.size === 0) return "none";
  return [...counts.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([type, count]) => `${type}=${count}`)
    .join(", ");
}

function fileDetails(path: string | undefined): string {
  if (path === undefined) return "ephemeral session; no file is written";
  try {
    const stat = statSync(path);
    return `${formatBytes(stat.size)} · modified ${new Date(stat.mtimeMs).toISOString()}`;
  } catch (error: unknown) {
    return error instanceof Error
      ? `unreadable · ${compactRuntimeValue(error.message)}`
      : "unreadable";
  }
}

function dollars(value: number): string {
  return Number.isFinite(value) ? `$${value.toFixed(4)}` : "unknown";
}

function cachePercent(input: number, cacheRead: number, cacheWrite: number): string {
  const total = input + cacheRead + cacheWrite;
  return total <= 0 ? "unknown" : `${((cacheRead / total) * 100).toFixed(1)}%`;
}

function contextRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const usage = host.session.getContextUsage();
  const snapshot = host.session.getContextRuntimeSnapshot();
  const promptOptions = snapshot?.systemPromptOptions;
  const promptAudit = snapshot?.promptCacheAudit;
  const percent = contextFillPercent(usage);
  return [
    {
      title: "context",
      rows: [
        { label: "usage", value: usage === undefined ? "unknown" : "available" },
        {
          label: "tokens",
          value:
            usage?.tokens === null
              ? "unknown after compaction"
              : String(usage?.tokens ?? "unknown"),
        },
        { label: "context window", value: String(usage?.contextWindow ?? "unknown") },
        {
          label: "fill",
          value: percent === undefined ? "unknown" : `${percent.toFixed(1)}%`,
          detail:
            percent === undefined
              ? "await a provider response after compaction"
              : contextFillLevel(percent),
        },
        { label: "provider snapshot", value: snapshot === undefined ? "not captured" : "captured" },
        { label: "provider messages", value: String(snapshot?.messages.length ?? "unknown") },
        { label: "system prompt chars", value: String(snapshot?.systemPrompt.length ?? "unknown") },
        {
          label: "selected prompt tools",
          value: String(promptOptions?.selectedTools?.length ?? "unknown"),
        },
        { label: "context files", value: String(promptOptions?.contextFiles?.length ?? "unknown") },
        { label: "prompt skills", value: String(promptOptions?.skills?.length ?? "unknown") },
        {
          label: "prompt audit",
          value:
            promptAudit === undefined
              ? "not run"
              : `${promptAudit.findings} finding${promptAudit.findings === 1 ? "" : "s"}`,
        },
        { label: "prompt audit severity", value: promptAudit?.worst ?? "none" },
      ],
    },
  ];
}

function usageRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const stats = host.session.getSessionStats();
  const cache = computeCacheWaste(
    host.sessionManager.getEntries(),
    host.runtimeHost.services.modelRuntime,
  );
  return [
    {
      title: "usage",
      rows: [
        { label: "user messages", value: String(stats.userMessages) },
        { label: "assistant messages", value: String(stats.assistantMessages) },
        { label: "tool calls", value: String(stats.toolCalls) },
        { label: "tool results", value: String(stats.toolResults) },
        { label: "input tokens", value: String(stats.tokens.input) },
        { label: "output tokens", value: String(stats.tokens.output) },
        { label: "cache read tokens", value: String(stats.tokens.cacheRead) },
        { label: "cache write tokens", value: String(stats.tokens.cacheWrite) },
        {
          label: "cache hit rate",
          value: cachePercent(stats.tokens.input, stats.tokens.cacheRead, stats.tokens.cacheWrite),
        },
        { label: "billed cost", value: dollars(stats.cost) },
        {
          label: "cache waste",
          value: `${cache.missedTokens} tokens · ${dollars(cache.missedCost)}`,
        },
        {
          label: "cache misses",
          value: String(cache.missCount),
          detail: "misses above the cache diagnostic noise floor",
        },
      ],
    },
  ];
}

function toolResultRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const ledger = host.session.getToolResultLedger();
  const grouped = new Map<
    string,
    { calls: number; original: number; final: number; lossy: number }
  >();
  for (const entry of ledger) {
    const current = grouped.get(entry.toolName) ?? { calls: 0, original: 0, final: 0, lossy: 0 };
    current.calls += 1;
    current.original += entry.originalTokens;
    current.final += entry.finalTokens;
    if (entry.lossy) current.lossy += 1;
    grouped.set(entry.toolName, current);
  }
  const limits = readToolResultLimits({
    cwd: host.sessionManager.getCwd(),
    agentDir: host.runtimeHost.services.agentDir,
    projectTrusted: host.settingsManager.isProjectTrusted(),
  });
  const rows: DebugSnapshotRow[] = [
    { label: "recorded results", value: String(ledger.length) },
    { label: "lossy rewrites", value: String(ledger.filter((entry) => entry.lossy).length) },
    {
      label: "tokens before policy",
      value: String(ledger.reduce((total, entry) => total + entry.originalTokens, 0)),
    },
    {
      label: "tokens after policy",
      value: String(ledger.reduce((total, entry) => total + entry.finalTokens, 0)),
    },
    { label: "hard result bytes", value: String(limits.hardResultBytes) },
    { label: "hard details bytes", value: String(limits.hardDetailsBytes) },
    { label: "search condensation minimum", value: String(limits.searchMinTokens) },
    { label: "web condensation minimum", value: String(limits.webMinTokens) },
    { label: "mcp head/tail lines", value: `${limits.mcpHeadLines}/${limits.mcpTailLines}` },
  ];
  for (const [tool, summary] of [...grouped.entries()].toSorted(([left], [right]) =>
    left.localeCompare(right),
  )) {
    rows.push({
      label: `tool · ${tool}`,
      value: `${summary.calls} calls · ${summary.original} → ${summary.final} tokens`,
      detail: `${summary.lossy} lossy rewrite${summary.lossy === 1 ? "" : "s"} · ${summary.original - summary.final} tokens saved`,
    });
  }
  return [{ title: "tool results", rows }];
}

function sessionStorageRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const entries = host.sessionManager.getEntries();
  const ids = new Set(entries.map((entry) => entry.id));
  const roots = entries.filter((entry) => entry.parentId === null).length;
  const orphans = entries.filter(
    (entry) => entry.parentId !== null && !ids.has(entry.parentId),
  ).length;
  const customTypes = entries
    .filter(
      (entry): entry is typeof entry & { customType: string } =>
        (entry.type === "custom" || entry.type === "custom_message") &&
        typeof entry.customType === "string",
    )
    .map((entry) => entry.customType);
  return [
    {
      title: "session storage",
      rows: [
        { label: "persistence", value: host.sessionManager.isPersisted() ? "enabled" : "disabled" },
        { label: "entries", value: String(entries.length) },
        { label: "active branch entries", value: String(host.sessionManager.getBranch().length) },
        { label: "tree roots", value: String(roots) },
        {
          label: "orphaned parents",
          value: String(orphans),
          detail:
            orphans === 0 ? "tree links are intact" : "inspect the session file before resuming",
        },
        { label: "entry kinds", value: entryTypeSummary(entries) },
        { label: "custom entry kinds", value: listSummary(customTypes) },
        {
          label: "compactions",
          value: String(entries.filter((entry) => entry.type === "compaction").length),
        },
        {
          label: "retries",
          value: String(entries.filter((entry) => entry.type === "retry").length),
        },
        {
          label: "labels",
          value: String(entries.filter((entry) => entry.type === "label").length),
        },
        { label: "active leaf", value: host.sessionManager.getLeafId() === null ? "unset" : "set" },
        { label: "session file", value: fileDetails(host.sessionManager.getSessionFile()) },
      ],
    },
  ];
}

function resourceRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const loader = host.runtimeHost.services.resourceLoader;
  const skills = loader.getSkills();
  const prompts = loader.getPrompts();
  const themes = loader.getThemes();
  const extensions = loader.getExtensions();
  return [
    {
      title: "resources",
      rows: [
        {
          label: "skills",
          value: String(skills.skills.length),
          detail: listSummary(skills.skills.map((skill) => skill.name)),
        },
        {
          label: "prompt templates",
          value: String(prompts.prompts.length),
          detail: listSummary(prompts.prompts.map((prompt) => prompt.name)),
        },
        {
          label: "themes",
          value: String(themes.themes.length),
          detail: listSummary(themes.themes.map((entry) => entry.name ?? "unnamed")),
        },
        { label: "agents files", value: String(loader.getAgentsFiles().agentsFiles.length) },
        { label: "append system prompts", value: String(loader.getAppendSystemPrompt().length) },
        { label: "extension load errors", value: String(extensions.errors.length) },
        { label: "skill diagnostics", value: String(skills.diagnostics.length) },
        { label: "prompt diagnostics", value: String(prompts.diagnostics.length) },
        { label: "theme diagnostics", value: String(themes.diagnostics.length) },
        {
          label: "disabled extensions",
          value: String(loader.getDisabledExtensionPaths?.().length ?? 0),
        },
      ],
    },
  ];
}

function extensionRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const result = host.runtimeHost.services.resourceLoader.getExtensions();
  const rows: DebugSnapshotRow[] = [
    { label: "loaded extensions", value: String(result.extensions.length) },
    { label: "load errors", value: String(result.errors.length) },
    {
      label: "tools",
      value: String(
        result.extensions.reduce((total, extension) => total + extension.tools.size, 0),
      ),
    },
    {
      label: "commands",
      value: String(
        result.extensions.reduce((total, extension) => total + extension.commands.size, 0),
      ),
    },
    {
      label: "flags",
      value: String(
        result.extensions.reduce((total, extension) => total + extension.flags.size, 0),
      ),
    },
    {
      label: "shortcuts",
      value: String(
        result.extensions.reduce((total, extension) => total + extension.shortcuts.size, 0),
      ),
    },
    {
      label: "settings tabs",
      value: String(
        result.extensions.reduce(
          (total, extension) => total + (extension.settingsTabs?.size ?? 0),
          0,
        ),
      ),
    },
    {
      label: "settings rows",
      value: String(
        result.extensions.reduce(
          (total, extension) => total + (extension.settingsRows?.size ?? 0),
          0,
        ),
      ),
    },
  ];
  for (const extension of result.extensions.toSorted((left, right) =>
    left.path.localeCompare(right.path),
  )) {
    rows.push({
      label: `extension · ${basename(extension.path)}`,
      value: `${extension.tools.size} tools · ${extension.commands.size} commands`,
      detail: `${extension.sourceInfo.source}/${extension.sourceInfo.scope} · ${extension.handlers.size} handlers`,
    });
  }
  return [{ title: "extensions", rows }];
}

function permissionRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
  const authority = host.session.extensionRunner.getToolAuthoritySnapshot();
  return [
    {
      title: "permissions",
      rows: [
        { label: "authority posture", value: authority.posture },
        { label: "authority bypass", value: String(authority.bypass) },
        { label: "ceiling posture", value: authority.ceiling.posture },
        { label: "ceiling bypass", value: String(authority.ceiling.bypassAllowed) },
        {
          label: "ceiling tools",
          value:
            authority.ceiling.tools === undefined
              ? "host allowlist"
              : listSummary(authority.ceiling.tools),
        },
        { label: "core permission service", value: String(authority.permissionAuthority) },
        { label: "project trusted", value: String(host.settingsManager.isProjectTrusted()) },
        { label: "quarantine", value: authority.quarantine.tainted ? "armed" : "clean" },
        { label: "quarantine sources", value: authority.quarantine.source ?? "none" },
      ],
    },
  ];
}

function auditRows(): readonly DebugSnapshotSection[] {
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

function networkRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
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

function subagentRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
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

function lifecycleRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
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

function recoveryRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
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
    ...usageRows(host),
    ...contextRows(host),
    ...toolResultRows(host),
    ...sessionStorageRows(host),
    ...resourceRows(host),
    ...extensionRows(host),
    ...permissionRows(host),
    ...auditRows(),
    ...networkRows(host),
    ...subagentRows(host),
    ...lifecycleRows(host),
    ...recoveryRows(host),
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
