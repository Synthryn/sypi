/**
 * jardopi-cacheaudit — prompt-cache stable-prefix audit (T-259).
 *
 * A one-byte change early in the prompt voids every cache breakpoint after it,
 * turning cache-reads into cache-writes and inflating the metered-fallback bill.
 * This extension runs a DETERMINISTIC, zero-LLM lint over the assembled stable
 * prefix — the system prompt, the tool definitions, and the leading (non-tail)
 * conversation messages — and flags volatile content sitting there: interpolated
 * dates, wall-clock times, session ids, mode/permission flags, usernames, plus
 * two structural risks (a non-canonical tool order and non-canonical JSON key
 * order). Each finding recommends moving the value to the tail (the live turn,
 * re-sent uncached anyway) or canonicalizing.
 *
 * Two surfaces, one registration:
 *   - `/cacheaudit` (on demand): full audit of the last-assembled prefix,
 *     rendered to the UI. The only command; registers NO model-facing tool (L2).
 *   - a `context` hook (periodic): captures the prefix each turn for the command
 *     and, once per session and only when `cacheaudit.auto` is on, notifies if a
 *     HIGH-severity volatile item is voiding the cache. Read-only — it never
 *     mutates the context (returns undefined).
 *
 * Payoff is observable via the existing `cache N%` statusline metric
 * (core `cacheHitPercent`, session-usage.ts). L1: imports only jardopi-core (via
 * config) and host types. L3: no state outside the session — the prefix snapshot
 * and the once-per-session latch are in-memory.
 */
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  auditPrefix,
  hasHighPrefixVolatility,
  type MessageLike,
  passiveNotice,
  renderReport,
  type ToolLike,
} from "./audit.ts";
import { type CacheAuditConfig, readCacheAuditConfig } from "./config.ts";

/** Injection seam so the passive path is driven deterministically in tests. */
export interface CacheAuditDeps {
  /** Resolve the active `cacheaudit` config; defaults to the profile reader. */
  readConfig?: (cwd: string) => CacheAuditConfig;
}

/** Flatten a message's `content` (string or text parts) to plain text. */
function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return (content as unknown[])
      .map((part) => {
        if (typeof part === "object" && part !== null) {
          const text = (part as Record<string, unknown>)["text"];
          if (typeof text === "string") return text;
        }
        return "";
      })
      .join("\n");
  }
  return "";
}

/** Adapt Pi's assembled messages onto the audit's Pi-agnostic shape. */
function adaptMessages(raw: readonly unknown[]): MessageLike[] {
  const out: MessageLike[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const role = record["role"];
    out.push({
      role: typeof role === "string" ? role : "message",
      text: messageText(record["content"]),
    });
  }
  return out;
}

/** Adapt Pi's `ToolInfo[]` onto the audit's `ToolLike[]` (defensive narrowing). */
function adaptTools(raw: readonly unknown[]): ToolLike[] {
  const out: ToolLike[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const name = record["name"];
    if (typeof name !== "string") continue;
    const guidelinesRaw = record["promptGuidelines"];
    const guidelines = Array.isArray(guidelinesRaw)
      ? (guidelinesRaw as unknown[]).filter((g): g is string => typeof g === "string")
      : [];
    const description = record["description"];
    out.push({
      name,
      description: typeof description === "string" ? description : "",
      guidelines,
      parameters: record["parameters"],
    });
  }
  return out;
}

/** Feature-detected `ctx.getSystemPrompt()` (guards against host-version drift). */
function systemPromptOf(ctx: ExtensionContext): string {
  const fn = (ctx as { getSystemPrompt?: unknown }).getSystemPrompt;
  if (typeof fn === "function") {
    const value: unknown = fn.call(ctx);
    if (typeof value === "string") return value;
  }
  return "";
}

/** Feature-detected `pi.getAllTools()` (guards against host-version drift). */
function allToolsOf(pi: ExtensionAPI): readonly unknown[] {
  const fn = (pi as { getAllTools?: unknown }).getAllTools;
  if (typeof fn === "function") {
    const value: unknown = fn.call(pi);
    if (Array.isArray(value)) return value as unknown[];
  }
  return [];
}

/** Wire the audit onto `pi`: the on-demand command plus the passive context hook. */
export function registerCacheAudit(pi: ExtensionAPI, deps: CacheAuditDeps = {}): void {
  const readConfig = deps.readConfig ?? readCacheAuditConfig;
  // Leading (non-tail) messages from the most recent context assembly, so the
  // command audits the same prefix Pi last sent. In-memory, per session (L3).
  let prefixMessages: readonly MessageLike[] = [];
  let passiveDone = false;

  pi.on("context", (event, ctx) => {
    const messages = adaptMessages(event.messages);
    // Strip the tail turn: volatile content in the live, uncached turn is expected.
    prefixMessages = messages.length > 0 ? messages.slice(0, -1) : [];

    if (!passiveDone && readConfig(ctx.cwd).auto) {
      passiveDone = true;
      // Passive path audits only system + tools (deepest region) to stay cheap;
      // the growing message list is left to the on-demand command.
      const report = auditPrefix({
        systemPrompt: systemPromptOf(ctx),
        tools: adaptTools(allToolsOf(pi)),
        prefixMessages: [],
      });
      if (hasHighPrefixVolatility(report)) {
        const notice = passiveNotice(report);
        if (notice !== undefined) ctx.ui.notify(notice, "warning");
      }
    }
    return undefined;
  });

  pi.registerCommand("cacheaudit", {
    description: "Audit the prompt-cache stable prefix for volatile content (dates/modes/ids)",
    handler: (_args: string, ctx: ExtensionCommandContext): Promise<void> => {
      const report = auditPrefix({
        systemPrompt: systemPromptOf(ctx),
        tools: adaptTools(allToolsOf(pi)),
        prefixMessages,
      });
      ctx.ui.notify(renderReport(report), "info");
      return Promise.resolve();
    },
  });
}

export default function (pi: ExtensionAPI): void {
  registerCacheAudit(pi);
}
