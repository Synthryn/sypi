/**
 * jardopi-anthropic-billing — make native Claude /login bill the subscription
 * (PLAN ext #2, B2, L6). Isolated so a Claude-Code protocol change breaks only
 * this extension.
 *
 * On an Anthropic OAuth request it presents as Anthropic's official first-party
 * CLI — first-party User-Agent + `x-app: cli` + the Claude-Code `anthropic-beta`
 * flags — and relocates any non-Claude-Code system prompt into the first user
 * message so the OAuth endpoint accepts the request. **Never emits `jardopi`**
 * on these requests (L6). Honest identity on plain API calls (no OAuth token →
 * this does nothing).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readState, statePath, writeState } from "../../core/index.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentDir } from "../../core/index.ts";

/** The exact identity Anthropic's first-party CLI presents. */
export const CC_SYSTEM_PROMPT = "You are Claude Code, Anthropic's official CLI for Claude.";
/** Claude-Code beta flags; oauth flag is what routes billing to the subscription. */
export const CC_BETA = ["claude-code-20250219", "oauth-2025-04-20"];
/** Last-resort version if every runtime probe fails. Never the ONLY source. */
export const FALLBACK_VERSION = "1.0.100";

const VERSION_RE = /(\d+\.\d+\.\d+)/;

/** First-party headers for a Claude-Code-style request. Pure. */
export function billingHeaders(
  version: string,
  existing: Record<string, string | null>,
): Record<string, string | null> {
  const betas = new Set<string>(CC_BETA);
  const current = existing["anthropic-beta"];
  if (typeof current === "string") {
    for (const flag of current.split(",")) {
      const trimmed = flag.trim();
      if (trimmed !== "") betas.add(trimmed);
    }
  }
  return {
    "user-agent": `claude-cli/${version} (external, cli)`,
    "x-app": "cli",
    "anthropic-beta": [...betas].join(","),
  };
}

function systemToText(system: unknown): string {
  if (typeof system === "string") return system;
  if (Array.isArray(system)) {
    return system
      .map((block) =>
        typeof block === "object" && block !== null && "text" in block
          ? String((block as { text: unknown }).text)
          : "",
      )
      .join("\n");
  }
  return "";
}

interface AnthropicPayload {
  system?: unknown;
  messages?: unknown[];
  [key: string]: unknown;
}

/**
 * Rewrite an Anthropic payload to the Claude-Code shape: system becomes the CC
 * identity string, and any original system prompt is relocated into a new first
 * user message. Idempotent (a payload already starting with CC identity is left
 * alone). Pure — returns a new payload, never mutates the input.
 */
export function rewritePayload(payload: unknown): unknown {
  if (typeof payload !== "object" || payload === null) return payload;
  const record = payload as AnthropicPayload;
  const systemText = systemToText(record.system);
  if (systemText.startsWith(CC_SYSTEM_PROMPT)) return payload;

  const next: AnthropicPayload = { ...record, system: CC_SYSTEM_PROMPT };
  if (systemText.trim() !== "") {
    const messages = Array.isArray(record.messages) ? [...record.messages] : [];
    messages.unshift({
      role: "user",
      content: [{ type: "text", text: systemText }],
    });
    next.messages = messages;
  }
  return next;
}

/** Is Anthropic authed via OAuth (subscription) rather than a bare API key? */
export function isAnthropicOAuth(): boolean {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(agentDir(), "auth.json"), "utf8"));
    if (typeof parsed !== "object" || parsed === null) return false;
    const entry: unknown = (parsed as Record<string, unknown>)["anthropic"];
    if (typeof entry !== "object" || entry === null) return false;
    const record = entry as Record<string, unknown>;
    return record["type"] === "oauth" || typeof record["access"] === "string";
  } catch {
    return false;
  }
}

/**
 * Resolve the Claude-Code version at runtime — env → cached → `claude --version`
 * → `brew` → fallback. Never hardcode-only (B2). Caches the resolved value in
 * jardopi state so later sessions skip the probes.
 */
export async function resolveVersion(pi: ExtensionAPI): Promise<string> {
  const override = process.env["ANTHROPIC_CLI_VERSION"];
  if (override !== undefined && VERSION_RE.test(override)) {
    return VERSION_RE.exec(override)?.[1] ?? FALLBACK_VERSION;
  }
  const cached = readState().cache?.["anthropicCliVersion"];
  if (typeof cached === "string" && VERSION_RE.test(cached)) return cached;

  const probes: Array<[string, string[]]> = [
    ["claude", ["--version"]],
    ["brew", ["list", "--versions", "claude"]],
  ];
  for (const [command, args] of probes) {
    try {
      const result = await pi.exec(command, args, { timeout: 3000 });
      const match = VERSION_RE.exec(result.stdout);
      if (result.code === 0 && match?.[1] !== undefined) {
        const version = match[1];
        writeState({ cache: { ...readState().cache, anthropicCliVersion: version } });
        return version;
      }
    } catch {
      // probe unavailable — try the next
    }
  }
  return FALLBACK_VERSION;
}

function isAnthropic(model: unknown): boolean {
  return (
    typeof model === "object" &&
    model !== null &&
    "provider" in model &&
    (model as { provider: unknown }).provider === "anthropic"
  );
}

export default function (pi: ExtensionAPI): void {
  // Ensure state dir/file exist so the version cache has somewhere to live.
  void statePath();

  pi.on("before_provider_headers", async (event, ctx) => {
    if (!isAnthropic(ctx.model) || !isAnthropicOAuth()) return;
    const version = await resolveVersion(pi);
    const patch = billingHeaders(version, event.headers as Record<string, string | null>);
    for (const [key, value] of Object.entries(patch)) {
      (event.headers as Record<string, string | null>)[key] = value;
    }
  });

  pi.on("before_provider_request", async (event, ctx) => {
    if (!isAnthropic(ctx.model) || !isAnthropicOAuth()) return undefined;
    return rewritePayload((event as { payload: unknown }).payload);
  });
}
