import { basename } from "node:path";
import { computeCacheWaste } from "../../../core/cache-stats.ts";
import { contextFillLevel, contextFillPercent } from "../../../core/context-fill.ts";
import { readToolResultLimits } from "../../../core/tool-results.ts";
import type { DebugSnapshotRow, DebugSnapshotSection } from "./settings-debug.ts";
import {
  cachePercent,
  dollars,
  entryTypeSummary,
  fileDetails,
  listSummary,
  type DebugRuntimeHost,
} from "./settings-debug-runtime-shared.ts";

export function contextRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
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

export function usageRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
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

export function toolResultRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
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

export function sessionStorageRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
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

export function resourceRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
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

export function extensionRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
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

export function permissionRows(host: DebugRuntimeHost): readonly DebugSnapshotSection[] {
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
