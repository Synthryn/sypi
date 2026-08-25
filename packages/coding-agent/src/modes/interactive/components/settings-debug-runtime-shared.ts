import { existsSync, statSync } from "node:fs";
import type { AgentSession } from "../../../core/agent-session.ts";
import type { AgentSessionRuntime } from "../../../core/agent-session-runtime.ts";
import type { SessionManager } from "../../../core/session-manager.ts";
import type { SettingsManager } from "../../../core/settings-manager.ts";
import { type TUI } from "@synthryn/sypi-tui";

export interface DebugRuntimeHost {
  readonly ui: TUI;
  readonly runtimeHost: AgentSessionRuntime;
  readonly session: AgentSession;
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;
}

export function compactRuntimeValue(value: string): string {
  return value.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim() || "empty";
}

export function formatBytes(bytes: number): string {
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

export function formatMilliseconds(milliseconds: number): string {
  return `${milliseconds.toFixed(2)} ms`;
}

export function fileStatus(path: string): string {
  try {
    if (!existsSync(path)) return "missing";
    const stat = statSync(path);
    return stat.isDirectory() ? "directory" : formatBytes(stat.size);
  } catch (error: unknown) {
    const detail = error instanceof Error ? compactRuntimeValue(error.message) : String(error);
    return `unreadable · ${detail}`;
  }
}

export function optionalBoolean(value: boolean | undefined): string {
  return value === undefined ? "unknown" : String(value);
}

export function terminalColorMode(): string {
  const colorTerm = process.env["COLORTERM"]?.toLowerCase();
  const term = process.env["TERM"]?.toLowerCase() ?? "";
  if (process.env["NO_COLOR"] !== undefined) return "disabled by NO_COLOR";
  if (colorTerm === "truecolor" || colorTerm === "24bit") return "truecolor";
  if (term.includes("256color")) return "256-color";
  return "terminal default";
}

export function messageRoleSummary(messages: readonly { readonly role: string }[]): string {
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

export function listSummary(values: readonly string[], limit = 20): string {
  if (values.length === 0) return "none";
  const sorted = [...new Set(values)].toSorted((left, right) => left.localeCompare(right));
  const shown = sorted.slice(0, limit);
  const omitted = sorted.length - shown.length;
  return `${shown.join(", ") || "none"}${omitted > 0 ? ` · ${omitted} more` : ""}`;
}

export function entryTypeSummary(entries: readonly { readonly type: string }[]): string {
  const counts = new Map<string, number>();
  for (const entry of entries) counts.set(entry.type, (counts.get(entry.type) ?? 0) + 1);
  return countSummary(counts);
}

export function countSummary(counts: ReadonlyMap<string, number>): string {
  if (counts.size === 0) return "none";
  return [...counts.entries()]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .map(([type, count]) => `${type}=${count}`)
    .join(", ");
}

export function fileDetails(path: string | undefined): string {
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

export function dollars(value: number): string {
  return Number.isFinite(value) ? `$${value.toFixed(4)}` : "unknown";
}

export function cachePercent(input: number, cacheRead: number, cacheWrite: number): string {
  const total = input + cacheRead + cacheWrite;
  return total <= 0 ? "unknown" : `${((cacheRead / total) * 100).toFixed(1)}%`;
}
