/**
 * jardopi-core/llm-child — a headless ONE-SHOT LLM query on the cheapest
 * currently-authed provider (T-198). The L1 backbone for offline passes
 * (T-199 capture, T-200 dream): memory can grow WITHOUT importing
 * jardopi-subagents — the spawn/LLM capability is core-owned.
 *
 * PATH CHOICE (investigated). Pi does expose a direct in-process completion
 * seam — `complete` from `@earendil-works/pi-ai/compat` fed by
 * `ctx.modelRegistry.getApiKeyAndHeaders` (jardopi-sessions uses it to
 * auto-name sessions). It is lighter per call, but it needs a LIVE
 * `ExtensionContext` (a model registry), which a truly headless/offline pass
 * does not have, and it would re-derive the model choice each call. This
 * primitive instead spawns a full `pi --mode json -p --no-session` child
 * (the same shape jardopi-subagents launches — referenced, never imported):
 *   - it needs no `ctx` — the provider is resolved from `auth.json` alone, so
 *     `opts` is genuinely optional and a dream/capture pass can call it cold;
 *   - the child process loads the OAuth provider extensions, and THEY inject
 *     each provider's first-party identity headers via their own hooks, so L6
 *     identity is preserved automatically — this module never emits `jardopi`
 *     nor hand-rolls any provider identity.
 * Bounded (timeout + output cap) and fail-closed: any no-auth / spawn / parse /
 * timeout condition resolves `undefined`, never throwing into the caller.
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
 * Is one stored credential currently usable? Mirrors jardopi-subagents' auth
 * check conceptually (T-181/182/183) but kept in core so no extension is
 * imported: an API key needs a non-empty `key`; an OAuth entry needs a
 * non-empty `access` that is either unexpired or backed by a `refresh` token
 * (Pi's AuthStorage refreshes expired access tokens on use).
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
 * Cheapest-first resolution catalog. Flat-rate subscription-OAuth coding plans
 * come first (~zero marginal cost, prefer when authed), then the metered floor
 * (DeepSeek via OpenRouter). Model ids are best-effort defaults — a drifted id
 * makes the child fail-closed (→ `undefined`), and callers may override the
 * whole catalog via `CheapQueryOptions.catalog`.
 */
export const DEFAULT_CHEAP_CATALOG: readonly CheapProvider[] = [
  { authKey: "kimi-coding", model: "kimi-coding/kimi-for-coding-highspeed" },
  { authKey: "minimax", model: "minimax/MiniMax-M2.7-highspeed" },
  { authKey: "xai", model: "xai/grok-4.1-fast-non-reasoning" },
  { authKey: "openrouter", model: "openrouter/deepseek/deepseek-chat" },
];

/**
 * The first catalog step whose auth key holds a valid credential — subscription
 * OAuth beats metered floor beats nothing. `undefined` when none is authed.
 */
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

/** A spawned child: its accumulated stdout once it exits, and a kill switch. */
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
/** Default query timeout. */
const DEFAULT_TIMEOUT_MS = 60_000;
/** Default cap on the returned answer length. */
const DEFAULT_MAX_CHARS = 4_000;

/**
 * The flag by which `pi` would accept a JSON schema for provider-constrained
 * decoding (Anthropic structured outputs / strict tool use, forwarded by the
 * CLI). This is an API param, NOT client identity — L6-safe. No released Pi
 * (≤0.80.x) exposes such a flag, so the `--help` probe below returns false and
 * the validate-and-retry fallback runs; when a Pi version ships structured
 * outputs, point this constant at the real flag and both the capability probe
 * and {@link spawnPiChild}'s emission move together — they can never disagree.
 */
const STRUCTURED_OUTPUT_FLAG = "--output-schema";
/** Total attempts in the no-constraint fallback: one shot plus one retry. */
const JSON_RETRY_ATTEMPTS = 2;

/**
 * Whether the host `pi` accepts a schema for constrained decoding. Feature-
 * detected off `pi --help` (Pi version drift is real — a pinned version list
 * would rot), so it reflects the actual installed binary rather than an
 * assumption. Injectable in {@link CheapQueryOptions.structuredOutput} for tests.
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
 * The real spawn: `pi --mode json -p --no-session --model <ref>`, prompt fed on
 * stdin (system block prepended when present), stdout accumulated (bounded) and
 * resolved on a clean exit. The child loads the OAuth provider extensions, so
 * its request carries the provider's first-party identity (L6) — nothing here
 * sets any identity. The binary is overridable via `JARDOPI_LLM_CMD` (tests /
 * alt installs). Never throws — a spawn error resolves `undefined`. When
 * `schema` is supplied the request carries {@link STRUCTURED_OUTPUT_FLAG} so the
 * provider constrains its output to it (only reached when the host advertises
 * the flag — a schema-as-API-param, never an identity signal, so L6 holds).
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
 * Why a {@link cheapQuery} attempt yielded no answer. Coarse by necessity: this
 * boundary reads only the child's exit code and stdout (stderr is `ignore`d), so
 * a quota-exhausted or auth-rejected provider is indistinguishable here from any
 * other non-zero exit.
 *  - `timeout` — the bounded wait fired and the child was killed.
 *  - `exit`    — the child produced nothing (non-zero exit / spawn failure);
 *                this is also how quota exhaustion and provider errors surface.
 *  - `parse`   — the child exited clean but emitted no usable answer (no
 *                assistant text, or output that failed schema validation).
 *  - `error`   — an unexpected throw inside cheapQuery's guarded body.
 */
export type CheapQueryFailureReason = "timeout" | "exit" | "parse" | "error";

/** One recorded background-call failure, for /doctor (T-238) to surface. */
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

/** Append one failure to the ring, evicting the oldest once it exceeds the cap. */
function recordCheapQueryFailure(
  provider: string,
  reason: CheapQueryFailureReason,
  timestamp: number,
): void {
  recentFailures.push({ provider, reason, timestamp });
  if (recentFailures.length > RECENT_FAILURE_CAP) recentFailures.shift();
}

/**
 * The most recent cheapQuery failures (oldest→newest), bounded at
 * {@link RECENT_FAILURE_CAP}. Returned as a copy so a caller cannot mutate the
 * ring. Lets /doctor (T-238) answer 'why didn't memory grow last night?' — a
 * quota/timeout/parse failure in an offline capture or dream pass is otherwise
 * invisible. Never populated on success.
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

/** Options for {@link cheapQuery}; every field is optional (and injectable). */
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
   * Typebox schema the answer must satisfy. When set, the resolved string is
   * guaranteed to `JSON.parse` into a schema-valid value: the host constrains
   * decoding to the schema when it can, otherwise the answer is validate-and-
   * retried against it. Absent (the default) leaves behavior byte-for-byte as
   * the free-text path. An API param, never client identity (L6).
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
 * Run a ONE-SHOT LLM query on the cheapest currently-authed provider. Resolves
 * the model's final answer, or `undefined` when no provider is authed, the child
 * fails to spawn, times out, or emits no parsable answer. Fail-closed by
 * contract: never throws into the caller.
 *
 * With `opts.schema`, the answer is made schema-valid instead of free text:
 * when the host can constrain decoding (feature-detected — Pi drift is real) the
 * schema rides on the request and one shot suffices; otherwise the answer is
 * validate-and-retried against the schema, and the retry loop is what makes
 * malformed JSON survivable. Either way the resolved string `JSON.parse`s into a
 * schema-valid value. The free-text path (no schema) is unchanged.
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
