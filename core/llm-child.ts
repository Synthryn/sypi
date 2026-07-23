/**
 * jardopi-core/llm-child — a headless one-shot LLM query on the cheapest
 * currently-authed provider, spawning a `pi --mode json` child (its own OAuth
 * extensions inject first-party identity headers, L6, automatically).
 */
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { type TSchema, Type } from "typebox";
import { Check } from "typebox/value";
import { authPath } from "./paths.ts";

/** Raw auth.json contents keyed by provider ({} when missing/corrupt). */
export type AuthMap = Record<string, unknown>;

/** Read Pi's auth.json (never throws; {} on missing/corrupt). */
export function readAuthMap(path: string = authPath()): AuthMap {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as AuthMap;
    }
  } catch {
    // missing or corrupt auth store — treat as no credentials
  }
  return {};
}

/**
 * Is one stored credential currently usable? An API key needs a non-empty
 * `key`; an OAuth entry needs an `access` token that's unexpired or refreshable.
 */
export function credentialValid(value: unknown, now: number): boolean {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  if (record["type"] === "api_key") {
    return typeof record["key"] === "string" && record["key"] !== "";
  }
  if (record["type"] === "oauth") {
    if (typeof record["access"] !== "string" || record["access"] === "") return false;
    const expires = record["expires"];
    if (typeof expires === "number" && expires > now) return true;
    return typeof record["refresh"] === "string" && record["refresh"] !== "";
  }
  return false;
}

/** One candidate provider in the cheapest-first resolution catalog. */
export interface CheapProvider {
  /** auth.json key that must hold a valid credential for this step. */
  authKey: string;
  /** `--model <provider>/<id>` reference handed to the child. */
  model: string;
}

/**
 * Cheapest-first resolution catalog: flat-rate subscription plans before the
 * metered floor. A drifted model id fails closed; override via `catalog`.
 */
export const DEFAULT_CHEAP_CATALOG: readonly CheapProvider[] = [
  { authKey: "kimi-coding", model: "kimi-coding/kimi-for-coding-highspeed" },
  { authKey: "minimax", model: "minimax/MiniMax-M2.7-highspeed" },
  { authKey: "xai", model: "xai/grok-4.1-fast-non-reasoning" },
  { authKey: "openrouter", model: "openrouter/deepseek/deepseek-chat" },
];

/** The first catalog step whose auth key holds a valid credential; `undefined` when none is authed. */
export function resolveCheapProvider(
  auth: AuthMap,
  now: number,
  catalog: readonly CheapProvider[] = DEFAULT_CHEAP_CATALOG,
): CheapProvider | undefined {
  return catalog.find((step) => credentialValid(auth[step.authKey], now));
}

/** A `message_end` assistant envelope; content is loosely typed so an unknown
 *  block (thinking, images) is skipped rather than rejecting the whole line. */
const AssistantEnvelope = Type.Object({
  type: Type.Literal("message_end"),
  message: Type.Object({
    role: Type.Literal("assistant"),
    content: Type.Array(Type.Unknown()),
  }),
});

/**
 * The text of one child JSON-mode stdout line when it is an assistant
 * `message_end`, else `undefined` (session header, tool-call-only messages,
 * malformed lines). External input, so it is Typebox-validated before use.
 */
export function extractAssistantText(line: string): string | undefined {
  const trimmed = line.trim();
  if (trimmed === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return undefined;
  }
  if (!Check(AssistantEnvelope, parsed)) return undefined;
  const parts: string[] = [];
  for (const block of parsed.message.content) {
    if (typeof block !== "object" || block === null) continue;
    const record = block as Record<string, unknown>;
    if (record["type"] !== "text") continue;
    const text = record["text"];
    if (typeof text === "string" && text.trim() !== "") parts.push(text);
  }
  const joined = parts.join("\n").trim();
  return joined === "" ? undefined : joined;
}

/** The child's final answer: the LAST assistant `message_end` text on stdout. */
export function parseFinalText(stdout: string): string | undefined {
  let last: string | undefined;
  for (const line of stdout.split("\n")) {
    const text = extractAssistantText(line);
    if (text !== undefined) last = text;
  }
  return last;
}

export interface LlmChildHandle {
  /** Resolves the full stdout on a clean exit, or `undefined` on failure. */
  wait: Promise<string | undefined>;
  /** Force-terminate the child (timeout path). */
  kill: () => void;
}

/** Spawns a headless child for `model`, feeding `prompt` on stdin. Injectable
 *  so the lifecycle is tested without a real process. When `schema` is present
 *  the child is asked to constrain its output to it (host permitting). */
export type SpawnChild = (
  model: string,
  prompt: string,
  system: string | undefined,
  /** JSON schema for provider-constrained decoding, or undefined for free text. */
  schema?: TSchema,
) => LlmChildHandle;

/** JSON event-stream print mode, ephemeral session — same flags subagents use. */
const JSON_MODE_ARGS = ["--mode", "json", "-p", "--no-session"] as const;
/** Cap on stdout we accumulate, so a runaway child can't bloat memory. */
const STDOUT_CAP = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_CHARS = 4_000;

/**
 * The flag `pi` would accept a JSON schema on for constrained decoding — an
 * API param, not client identity (L6-safe). No released Pi exposes it yet.
 */
const STRUCTURED_OUTPUT_FLAG = "--output-schema";
/** Total attempts in the no-constraint fallback: one shot plus one retry. */
const JSON_RETRY_ATTEMPTS = 2;

/**
 * Whether the host `pi` accepts a schema for constrained decoding.
 * Feature-detected off `pi --help` rather than a pinned version list.
 */
export type StructuredOutputProbe = () => boolean;

/** Memoized `--help` capability probe (the binary can't change mid-process).
 *  Fail-closed to `false`: any spawn/timeout error keeps callers on the
 *  validate-and-retry fallback rather than emitting a flag the host can't parse. */
let structuredOutputSupport: boolean | undefined;
function hostSupportsStructuredOutput(): boolean {
  if (structuredOutputSupport === undefined) {
    try {
      const command = process.env["JARDOPI_LLM_CMD"] ?? "pi";
      const help = execFileSync(command, ["--help"], {
        encoding: "utf8",
        timeout: 5_000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      structuredOutputSupport = help.includes(STRUCTURED_OUTPUT_FLAG);
    } catch {
      structuredOutputSupport = false;
    }
  }
  return structuredOutputSupport;
}

/** Strip a ```json fence / salvage the outermost JSON value from model prose. */
function extractJsonText(text: string): string {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (fenced?.[1] ?? text).trim();
  const start = body.search(/[[{]/);
  if (start === -1) return body;
  const end = Math.max(body.lastIndexOf("}"), body.lastIndexOf("]"));
  return end > start ? body.slice(start, end + 1) : body;
}

/**
 * Parse + validate `text` against `schema`, returning canonical JSON on success
 * and `undefined` on any malformed / off-schema output. This is the gate the
 * fallback retry loop turns on, and the defensive check on the constrained path.
 */
function validateJson(schema: TSchema, text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJsonText(text));
  } catch {
    return undefined;
  }
  return Check(schema, parsed) ? JSON.stringify(parsed) : undefined;
}

/**
 * The real spawn: `pi --mode json -p --no-session --model <ref>`, prompt fed
 * on stdin, stdout accumulated (bounded). The child's own OAuth extensions
 * carry provider identity (L6) — nothing here sets any. Never throws.
 */
function spawnPiChild(
  model: string,
  prompt: string,
  system: string | undefined,
  schema?: TSchema,
): LlmChildHandle {
  const command = process.env["JARDOPI_LLM_CMD"] ?? "pi";
  const structured = schema !== undefined ? [STRUCTURED_OUTPUT_FLAG, JSON.stringify(schema)] : [];
  const child = spawn(command, [...JSON_MODE_ARGS, "--model", model, ...structured], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  let out = "";
  if (child.stdout !== null) {
    child.stdout.setEncoding("utf8");
    child.stdout.on("error", () => {
      // Child gone / pipe reset — no more stdout to read.
    });
    child.stdout.on("data", (chunk: string) => {
      if (out.length < STDOUT_CAP) out = (out + chunk).slice(0, STDOUT_CAP);
    });
  }
  // A child that dies mid-write EPIPEs the stdin pipe; swallow it so the dead
  // child can't take the host down (the process close/error paths settle wait).
  child.stdin?.on("error", () => {
    // EPIPE / stream destroyed — the prompt can't land; the child is gone.
  });
  if (child.pid !== undefined) {
    const body = system !== undefined && system !== "" ? `${system}\n\n${prompt}\n` : `${prompt}\n`;
    child.stdin?.write(body);
    child.stdin?.end();
  }
  const wait = new Promise<string | undefined>((resolve) => {
    child.on("close", (code) => resolve(code === 0 ? out : undefined));
    child.on("error", () => resolve(undefined));
  });
  return {
    wait,
    kill: () => {
      child.kill();
    },
  };
}

/**
 * Why a {@link cheapQuery} attempt yielded no answer. Coarse by necessity:
 * stderr is ignored, so a quota-exhausted provider looks like any other
 * non-zero exit (`exit`); see also `timeout`, `parse`, `error`.
 */
export type CheapQueryFailureReason = "timeout" | "exit" | "parse" | "error";

/** One recorded background-call failure, for /doctor to surface. */
export interface CheapQueryFailure {
  /** auth.json key of the provider that was tried (e.g. `kimi-coding`). */
  provider: string;
  /** Coarse cause of the empty result; see {@link CheapQueryFailureReason}. */
  reason: CheapQueryFailureReason;
  /** Epoch ms (cheapQuery's clock) at which the failure was recorded. */
  timestamp: number;
}

/** How many recent failures the ring keeps; the oldest is evicted past this. */
const RECENT_FAILURE_CAP = 20;
/** Bounded in-memory ring of recent cheapQuery failures (oldest→newest). Purely
 *  additive observability: written only on failure, read only on demand, so it
 *  costs zero standing tokens and never affects cheapQuery's fail-open contract. */
const recentFailures: CheapQueryFailure[] = [];

function recordCheapQueryFailure(
  provider: string,
  reason: CheapQueryFailureReason,
  timestamp: number,
): void {
  recentFailures.push({ provider, reason, timestamp });
  if (recentFailures.length > RECENT_FAILURE_CAP) recentFailures.shift();
}

/**
 * The most recent cheapQuery failures (oldest→newest), a copy so a caller
 * can't mutate the ring. Lets /doctor surface an otherwise-invisible failure.
 */
export function recentCheapQueryFailures(): readonly CheapQueryFailure[] {
  return recentFailures.slice();
}

/** A bounded wait's outcome: the child's stdout (`undefined` on non-zero exit or
 *  spawn failure), or a timeout that has already killed the child. */
type BoundedResult =
  | { readonly timedOut: true }
  | { readonly timedOut: false; readonly raw: string | undefined };

/** Race a child against a timeout: kills it and reports `timedOut` if the timer
 *  wins, so a hung child can never block the caller. */
async function waitBounded(handle: LlmChildHandle, timeoutMs: number): Promise<BoundedResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onTimeout = new Promise<BoundedResult>((resolve) => {
    timer = setTimeout(() => {
      handle.kill();
      resolve({ timedOut: true });
    }, timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([
      handle.wait.then((raw): BoundedResult => ({ timedOut: false, raw })),
      onTimeout,
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface CheapQueryOptions {
  /** Optional system-prompt block, prepended to the prompt. */
  system?: string;
  /** Overall timeout before the child is killed (default 60s). */
  timeoutMs?: number;
  /** Cap on the returned answer length (default 4000 chars). */
  maxChars?: number;
  /** Override the cheapest-first provider catalog. */
  catalog?: readonly CheapProvider[];
  /** Override the auth.json path (tests). */
  authPath?: string;
  /** Clock, for deterministic credential-expiry tests. */
  now?: () => number;
  /** Override the spawn seam (tests). */
  spawn?: SpawnChild;
  /**
   * Typebox schema the answer must satisfy — host-constrained when it can,
   * else validate-and-retried. An API param, never client identity (L6).
   */
  schema?: TSchema;
  /** Override the host structured-output capability probe (tests). */
  structuredOutput?: StructuredOutputProbe;
}

/** A spawn→wait→parse cycle's result: the child's final answer text, or the
 *  reason it produced none (timeout / non-zero exit / unparsable output). */
type FetchOutcome =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: CheapQueryFailureReason };

/** One spawn→wait→parse cycle. Fail-closed: on timeout/exit/parse it reports the
 *  reason instead of throwing, so cheapQuery both fails open AND can record why. */
async function fetchFinalText(
  spawnChild: SpawnChild,
  model: string,
  prompt: string,
  system: string | undefined,
  timeoutMs: number,
  schema: TSchema | undefined,
): Promise<FetchOutcome> {
  const handle = spawnChild(model, prompt, system, schema);
  const result = await waitBounded(handle, timeoutMs);
  if (result.timedOut) return { ok: false, reason: "timeout" };
  if (result.raw === undefined) return { ok: false, reason: "exit" };
  const text = parseFinalText(result.raw);
  return text === undefined ? { ok: false, reason: "parse" } : { ok: true, text };
}

/**
 * Run a one-shot LLM query on the cheapest currently-authed provider.
 * Fail-closed: resolves `undefined` rather than throwing on any failure.
 * With `opts.schema`, the resolved string is guaranteed schema-valid JSON.
 */
export async function cheapQuery(
  prompt: string,
  opts: CheapQueryOptions = {},
): Promise<string | undefined> {
  const now = (opts.now ?? Date.now)();
  // Set once a provider is resolved, so the catch path can still attribute an
  // unexpected throw to the provider it happened under.
  let attempted: string | undefined = undefined;
  try {
    const auth = readAuthMap(opts.authPath ?? authPath());
    const provider = resolveCheapProvider(auth, now, opts.catalog ?? DEFAULT_CHEAP_CATALOG);
    if (provider === undefined) return undefined;
    attempted = provider.authKey;
    const spawnChild = opts.spawn ?? spawnPiChild;
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const { model } = provider;

    if (opts.schema === undefined) {
      const outcome = await fetchFinalText(
        spawnChild,
        model,
        prompt,
        opts.system,
        timeoutMs,
        undefined,
      );
      if (!outcome.ok) {
        recordCheapQueryFailure(provider.authKey, outcome.reason, now);
        return undefined;
      }
      const cap = opts.maxChars ?? DEFAULT_MAX_CHARS;
      return outcome.text.length > cap ? outcome.text.slice(0, cap) : outcome.text;
    }

    // Schema mode. `maxChars` is intentionally not applied — slicing structured
    // JSON would corrupt it, and STDOUT_CAP + the schema already bound the size.
    const schema = opts.schema;
    const supported = (opts.structuredOutput ?? hostSupportsStructuredOutput)();
    if (supported) {
      // Host-constrained decoding: one shot, no retry loop. Validate defensively
      // (a misbehaving host is still fail-closed, never a throw).
      const outcome = await fetchFinalText(
        spawnChild,
        model,
        prompt,
        opts.system,
        timeoutMs,
        schema,
      );
      if (!outcome.ok) {
        recordCheapQueryFailure(provider.authKey, outcome.reason, now);
        return undefined;
      }
      const valid = validateJson(schema, outcome.text);
      if (valid === undefined) {
        recordCheapQueryFailure(provider.authKey, "parse", now);
        return undefined;
      }
      return valid;
    }
    // Fallback: the host can't constrain output, so validate-and-retry against
    // the schema and return the first answer that parses clean. On exhaustion,
    // record the last attempt's reason (an off-schema answer counts as `parse`).
    let lastReason: CheapQueryFailureReason = "parse";
    for (let attempt = 0; attempt < JSON_RETRY_ATTEMPTS; attempt += 1) {
      const outcome = await fetchFinalText(
        spawnChild,
        model,
        prompt,
        opts.system,
        timeoutMs,
        undefined,
      );
      if (!outcome.ok) {
        lastReason = outcome.reason;
        continue;
      }
      const valid = validateJson(schema, outcome.text);
      if (valid !== undefined) return valid;
      lastReason = "parse";
    }
    recordCheapQueryFailure(provider.authKey, lastReason, now);
    return undefined;
  } catch {
    // Fail-closed — a headless helper must never surface an error to its caller.
    // Record it too (once a provider was chosen) so a silent throw stays visible.
    if (attempted !== undefined) recordCheapQueryFailure(attempted, "error", now);
    return undefined;
  }
}
