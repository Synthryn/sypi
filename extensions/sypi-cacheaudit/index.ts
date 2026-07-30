/**
 * sypi-cacheaudit: prompt-cache stable-prefix audit.
 *
 * A `context` hook captures each turn's prefix in memory and, once per
 * session when `cacheaudit.auto` is on, warns of high-severity volatile
 * content; `/cacheaudit` reruns the same audit on demand with the full report.
 */
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@synthryn/sypi-coding-agent";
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
  readConfig?: (cwd: string, projectTrusted: boolean) => CacheAuditConfig;
}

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

export function registerCacheAudit(pi: ExtensionAPI, deps: CacheAuditDeps = {}): void {
  const readConfig = deps.readConfig ?? readCacheAuditConfig;
  // Leading (non-tail) messages from the most recent context assembly, so the
  // command audits the same prefix Pi last sent. In-memory, per session.
  let prefixMessages: readonly MessageLike[] = [];
  let passiveDone = false;

  pi.on("context", (event, ctx) => {
    const messages = adaptMessages(event.messages);
    // Strip the tail turn: volatile content in the live, uncached turn is expected.
    prefixMessages = messages.length > 0 ? messages.slice(0, -1) : [];

    if (!passiveDone && readConfig(ctx.cwd, ctx.isProjectTrusted()).auto) {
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
