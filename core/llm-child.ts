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
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { Type } from "typebox";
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
 *  so the lifecycle is tested without a real process. */
export type SpawnChild = (
  model: string,
  prompt: string,
  system: string | undefined,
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
 * The real spawn: `pi --mode json -p --no-session --model <ref>`, prompt fed on
 * stdin (system block prepended when present), stdout accumulated (bounded) and
 * resolved on a clean exit. The child loads the OAuth provider extensions, so
 * its request carries the provider's first-party identity (L6) — nothing here
 * sets any identity. The binary is overridable via `JARDOPI_LLM_CMD` (tests /
 * alt installs). Never throws — a spawn error resolves `undefined`.
 */
function spawnPiChild(model: string, prompt: string, system: string | undefined): LlmChildHandle {
  const command = process.env["JARDOPI_LLM_CMD"] ?? "pi";
  const child = spawn(command, [...JSON_MODE_ARGS, "--model", model], {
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

/** Race a child against a timeout: kills it and resolves `undefined` if the
 *  timer wins, so a hung child can never block the caller. */
async function waitBounded(handle: LlmChildHandle, timeoutMs: number): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onTimeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      handle.kill();
      resolve(undefined);
    }, timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([handle.wait, onTimeout]);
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
}

/**
 * Run a ONE-SHOT LLM query on the cheapest currently-authed provider. Resolves
 * the model's final answer (bounded to `maxChars`), or `undefined` when no
 * provider is authed, the child fails to spawn, times out, or emits no parsable
 * answer. Fail-closed by contract: never throws into the caller.
 */
export async function cheapQuery(
  prompt: string,
  opts: CheapQueryOptions = {},
): Promise<string | undefined> {
  try {
    const now = (opts.now ?? Date.now)();
    const auth = readAuthMap(opts.authPath ?? authPath());
    const provider = resolveCheapProvider(auth, now, opts.catalog ?? DEFAULT_CHEAP_CATALOG);
    if (provider === undefined) return undefined;
    const spawnChild = opts.spawn ?? spawnPiChild;
    const handle = spawnChild(provider.model, prompt, opts.system);
    const raw = await waitBounded(handle, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    if (raw === undefined) return undefined;
    const text = parseFinalText(raw);
    if (text === undefined) return undefined;
    const cap = opts.maxChars ?? DEFAULT_MAX_CHARS;
    return text.length > cap ? text.slice(0, cap) : text;
  } catch {
    // Fail-closed — a headless helper must never surface an error to its caller.
    return undefined;
  }
}
