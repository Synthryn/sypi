/**
 * sypi-core/llm-child — a headless one-shot LLM query on the cheapest
 * currently-authed provider, spawning a `--mode json` child of the host CLI.
 * The static readers (auth map, catalog, failure ring) live in product core
 * (`core/cheap-query-readers`) and are re-exported here so the root facade
 * keeps its full surface; this file owns the spawn half.
 */
import { execFileSync, spawn } from "node:child_process";
import { type TSchema, Type } from "typebox";
import { Check } from "typebox/value";
import { hostCommand } from "../packages/coding-agent/src/core/paths.ts";
import {
  type CheapQueryFailureReason,
  type CheapQueryOptions,
  DEFAULT_CHEAP_CATALOG,
  type LlmChildHandle,
  readAuthMap,
  recordCheapQueryFailure,
  resolveCheapProvider,
  type SpawnChild,
} from "../packages/coding-agent/src/core/cheap-query-readers.ts";

export {
  type AuthMap,
  type CheapProvider,
  type CheapQueryFailure,
  type CheapQueryFailureReason,
  type CheapQueryOptions,
  DEFAULT_CHEAP_CATALOG,
  type LlmChildHandle,
  readAuthMap,
  credentialValid,
  recentCheapQueryFailures,
  resolveCheapProvider,
  type SpawnChild,
  type StructuredOutputProbe,
} from "../packages/coding-agent/src/core/cheap-query-readers.ts";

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

/** JSON event-stream print mode, ephemeral session — same flags subagents use. */
const JSON_MODE_ARGS = ["--mode", "json", "-p", "--no-session"] as const;
/** Cap on stdout we accumulate, so a runaway child can't bloat memory. */
const STDOUT_CAP = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_CHARS = 4_000;

/** Flag SyPi accepts a JSON schema on for constrained decoding. */
const STRUCTURED_OUTPUT_FLAG = "--output-schema";
/** Total attempts in the no-constraint fallback: one shot plus one retry. */
const JSON_RETRY_ATTEMPTS = 2;

/** Memoized `--help` probe. Fail-closed to `false` on any error, so callers fall back to validate-and-retry. */
let structuredOutputSupport: boolean | undefined;
function hostSupportsStructuredOutput(): boolean {
  if (structuredOutputSupport === undefined) {
    try {
      const command = process.env["SYPI_LLM_CMD"] ?? hostCommand();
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

/** Parse + validate `text` against `schema`, returning canonical JSON or `undefined` on any mismatch. */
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
 * The real spawn: `--mode json -p --no-session --model <ref>`, prompt fed
 * on stdin, stdout accumulated (bounded). The child's own OAuth extensions
 * carry provider identity — nothing here sets any. Never throws.
 */
function spawnPiChild(
  model: string,
  prompt: string,
  system: string | undefined,
  schema?: TSchema,
): LlmChildHandle {
  const command = process.env["SYPI_LLM_CMD"] ?? hostCommand();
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
    const auth = readAuthMap(opts.authPath);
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
