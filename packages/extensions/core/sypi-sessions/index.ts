/**
 * sypi-sessions — automatic session naming.
 *
 * Auto-naming replaces the native `/name` workflow: after the first turn of a
 * new, still-unnamed session, a fire-and-forget completion on the cheapest
 * reachable model derives a short title and sets it via `setSessionName`. It
 * runs at most once per session, never renames a session the user already
 * named, routes through the host auth and headers, and silently skips when no
 * cheap model is reachable. Every `ctx` read happens before the first await,
 * since a mid-call session replacement invalidates it. The package reads
 * only; it creates no on-disk state.
 */
import {
  complete,
  type Api,
  type AssistantMessage,
  type Context,
  type Message,
  type Model,
  type ProviderStreamOptions,
} from "@synthryn/sypi-ai/compat";
import type { ExtensionAPI, ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";
import { readSessionsConfig } from "./config.ts";

// ---------------------------------------------------------------------------
// Auto session naming — after the first turn, name a new unnamed session with a
// cheap out-of-band completion. Replaces SyPi's unhideable native /name workflow.
// ---------------------------------------------------------------------------

/** System prompt for the namer — terse, so the call stays cheap. */
const NAME_SYSTEM_PROMPT =
  "You name coding-assistant sessions. Read the user's first request and reply " +
  "with ONLY a 3-6 word title for the session — no punctuation, no quotes, no " +
  "preamble, just the title.";

/**
 * Pre-sanitize a model-proposed title: collapse whitespace/newlines, strip
 * wrapping quotes, and cap the length. SyPi normalizes names internally too, but
 * clean input avoids its truncation warning path.
 */
export function sanitizeSessionName(raw: string, nameMax: number): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  const dequoted = collapsed
    .replace(/^["'`]+/, "")
    .replace(/["'`]+$/, "")
    .trim();
  return dequoted.length > nameMax ? dequoted.slice(0, nameMax).trim() : dequoted;
}

/** How much of the first user prompt to feed the namer. */
const PROMPT_MAX = 500;

/** Pull display text out of a message `content` field (string or block array). */
function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block !== "object" || block === null) continue;
    const record = block as Record<string, unknown>;
    if (record["type"] === "text" && typeof record["text"] === "string") {
      parts.push(record["text"]);
    }
  }
  return parts.join(" ");
}

/** First user prompt from the session branch, single-lined and truncated. */
function firstUserText(entries: readonly unknown[]): string | undefined {
  for (const entry of entries) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    if (record["type"] !== "message") continue;
    const message = record["message"];
    if (typeof message !== "object" || message === null) continue;
    const inner = message as Record<string, unknown>;
    if (inner["role"] !== "user") continue;
    const text = contentText(inner["content"]).replace(/\s+/g, " ").trim();
    if (text !== "") return text.length > PROMPT_MAX ? text.slice(0, PROMPT_MAX) : text;
  }
  return undefined;
}

/** The registry surface the cheap-model probe needs (a subset of ModelRegistry). */
export interface CheapModelSource {
  getAvailable(): Model<Api>[];
  isUsingOAuth(model: Model<Api>): boolean;
}

/** Per-request price proxy: input + output rate. Cheapest wins. */
function modelPrice(model: Model<Api>): number {
  return model.cost.input + model.cost.output;
}

/** The cheapest model in the list, or undefined when the list is empty. */
function cheapest(models: readonly Model<Api>[]): Model<Api> | undefined {
  return models.length === 0
    ? undefined
    : models.toSorted((a, b) => modelPrice(a) - modelPrice(b))[0];
}

/**
 * Pick the cheapest reachable model to name a session, preferring
 * subscription-OAuth: Anthropic Haiku, then smallest xAI Grok, then cheapest
 * OpenRouter. Undefined when nothing qualifies, so the caller silently skips.
 */
export function pickCheapModel(source: CheapModelSource): Model<Api> | undefined {
  const available = source.getAvailable();
  const haiku = cheapest(
    available.filter(
      (m) => m.provider === "anthropic" && /haiku/i.test(m.id) && source.isUsingOAuth(m),
    ),
  );
  if (haiku !== undefined) return haiku;
  const grok = cheapest(
    available.filter((m) => m.provider === "xai" && /grok/i.test(m.id) && source.isUsingOAuth(m)),
  );
  if (grok !== undefined) return grok;
  return cheapest(available.filter((m) => m.provider === "openrouter"));
}

/** Plain-text content of an assistant completion, joined across text blocks. */
function assistantText(message: AssistantMessage): string {
  return message.content
    .filter((block): block is { type: "text"; text: string } => block.type === "text")
    .map((block) => block.text)
    .join(" ");
}

/** The out-of-band completion seam — SyPi's real `complete`, faked in tests. */
export type CompleteFn = (
  model: Model<Api>,
  context: Context,
  options: ProviderStreamOptions,
) => Promise<AssistantMessage>;

/** Injectable deps for auto-naming (only the completion call needs faking). */
export interface AutoNameDeps {
  complete: CompleteFn;
}

function registrationConfig(api: ExtensionAPI): { nameMax: number } {
  return readSessionsConfig({
    readScopedSettings: (name) => api.readRegistrationScopedSettings(name),
  });
}

function registerSessionSettings(api: ExtensionAPI): void {
  if (typeof api.registerSettingsRow !== "function") return;
  const currentNameMax = registrationConfig(api).nameMax;
  api.registerSettingsRow({
    id: "extension-sessions-name-max",
    tab: "interaction",
    group: "session naming",
    label: "automatic title length",
    description: "maximum characters used by automatic session titles",
    currentValue: () => String(registrationConfig(api).nameMax),
    values: [...new Set(["32", "48", "60", "80", "100", String(currentNameMax)])],
    change: (value, ctx): void => {
      const nameMax = Number(value);
      if (Number.isInteger(nameMax) && nameMax > 0) {
        ctx.updateScopedSettings("sessions", (current) => ({ ...current, nameMax }));
      }
    },
  });
}

/**
 * Substring of the host's stale-context guard message (session replacement).
 * Not re-exported by the extension-api barrel, so this package carries its own
 * narrow probe.
 */
const STALE_MARKER = "stale after session replacement";

/** True when `error` is the host's stale-context guard; naming then bails silently. */
function isStaleContextError(error: unknown): boolean {
  return error instanceof Error && error.message.includes(STALE_MARKER);
}

/**
 * Name the current session from its first user prompt, once; no-ops when
 * already named, promptless, or nothing reachable. Every `ctx` read happens
 * before the first await, since a mid-call session replacement invalidates it.
 */
export async function autoNameSession(
  api: ExtensionAPI,
  ctx: ExtensionContext,
  runComplete: CompleteFn,
): Promise<void> {
  const existing = api.getSessionName();
  if (existing !== undefined && existing.trim() !== "") return;

  const nameMax = readSessionsConfig(ctx).nameMax;

  const prompt = firstUserText(ctx.sessionManager.getBranch());
  if (prompt === undefined) return;

  const model = pickCheapModel(ctx.modelRegistry);
  if (model === undefined) return;

  const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
  if (!auth.ok || auth.apiKey === undefined || auth.apiKey === "") return;

  const options: ProviderStreamOptions = { apiKey: auth.apiKey };
  if (auth.headers !== undefined) options.headers = auth.headers;
  if (auth.env !== undefined) options.env = auth.env;

  const userMessage: Message = {
    role: "user",
    content: [{ type: "text", text: prompt }],
    timestamp: Date.now(),
  };
  const response = await runComplete(
    model,
    { systemPrompt: NAME_SYSTEM_PROMPT, messages: [userMessage] },
    options,
  );
  const title = sanitizeSessionName(assistantText(response), nameMax);
  if (title === "") return;

  // Re-check: the user may have named the session while the call was in
  // flight (don't clobber it), or replaced it entirely (api.getSessionName
  // then throws SyPi's stale guard — bail silently; other failures propagate).
  let current: string | undefined;
  try {
    current = api.getSessionName();
  } catch (error) {
    if (isStaleContextError(error)) return;
    throw error;
  }
  if (current === undefined || current.trim() === "") api.setSessionName(title);
}

/**
 * Wire auto-naming to `turn_end`. Fires at most once per session (closure flag —
 * one factory call per SyPi session) and never blocks the turn: the async naming
 * work is dispatched fire-and-forget, with any failure swallowed.
 */
export function registerAutoName(api: ExtensionAPI, deps: Partial<AutoNameDeps> = {}): void {
  const runComplete: CompleteFn = deps.complete ?? complete;
  let attempted = false;
  api.on("turn_end", (_event, ctx): void => {
    if (attempted) return;
    attempted = true;
    void autoNameSession(api, ctx, runComplete).catch(() => {
      // Best-effort: naming failures never surface or interrupt the session.
    });
  });
}

export default function (api: ExtensionAPI): void {
  registerSessionSettings(api);
  registerAutoName(api);
}
