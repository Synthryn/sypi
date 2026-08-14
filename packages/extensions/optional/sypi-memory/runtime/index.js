/**
 * sypi-memory: local vector memory.
 *
 * One `memory` tool (op: add | search | forget) and a `context` hook retrieve
 * the top-k relevant notes each turn. Retrieval is bounded to top-k. Facts use
 * project-slug namespaces plus a shared `global` namespace. They are embedded
 * with bge-small-en-v1.5 and stored in one sqlite-vec file under
 * `~/.sypi/memory/`. Nothing is written into the project repository. Injected
 * store and embedder dependencies allow testing without a model download. The
 * `/memory` command shares the store closure with the tool.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { Type } from "typebox";
import {
  extensionStateDir,
  genericToolCard,
  projectStateKey,
  strArg,
  toolCardRenderers,
} from "@synthryn/sypi-coding-agent/extension-api";
import { sessionIdOf } from "./capture.js";
import { registerMemoryCommand } from "./command.js";
import { FailureStore } from "./failures.js";
import { BGE_SMALL_DIM, EmbedderUnavailableError, resolveEmbedderChecked } from "./embed.js";
import {
  DEFAULT_LOCAL_EMBEDDER_FOOTPRINT_BYTES,
  DEFAULT_LOCAL_EMBEDDER_MODULE,
  localEmbedderOptions,
  MEMORY_POLICY_DEFAULTS,
  resolveMemoryRuntimeSettings,
} from "./config.js";
import { sanitizeForInjection } from "./scan.js";
import { registerMemorySettings } from "./settings.js";
import { MMR_LAMBDA, rankHybrid } from "./score.js";
import { GLOBAL_NAMESPACE, openStore } from "./store.js";
import { namespacesFor, wireCapture, wireDream, wireFailures } from "./wiring.js";
/**
 * sypi-memory — local vector memory.
 *
 * One `memory` tool (op: add | search | forget) plus a `context` hook that
 * auto-retrieves the top-k relevant notes each turn and prepends them, bounded
 * to top-k, never the whole store. Facts are namespaced by project slug (with a
 * shared `global` namespace), embedded with bge-small-en-v1.5, and stored in a
 * single sqlite-vec file under `~/.sypi/memory/`. Nothing is ever
 * written into the user's repo. The store/embedder are injected so the
 * whole surface is testable without a model download. A human-facing `/memory`
 * command (bare = open recent notes · `<query>` = search · `forget <id>` =
 * delete) shares the same store closure, so tool and command never diverge.
 */
export { sessionIdOf } from "./capture.js";
export {
  DEFAULT_LOCAL_EMBEDDER_FOOTPRINT_BYTES,
  DEFAULT_LOCAL_EMBEDDER_MODULE,
  MEMORY_AGGRESSIVENESS_VALUES,
  MEMORY_POLICY_DEFAULTS,
  localEmbedderOptions,
  resolveMemoryRuntimeSettings,
} from "./config.js";
export { FAILURE_HINT_TYPE, namespacesFor } from "./wiring.js";
/** How many notes the context hook injects per turn. */
export const RETRIEVE_K = MEMORY_POLICY_DEFAULTS.default.retrieveK;
/** Minimum hybrid score for a note to be worth auto-injecting. */
export const INJECT_FLOOR = MEMORY_POLICY_DEFAULTS.default.injectionFloor;
/**
 * How many vector candidates to overfetch before hybrid reranking. A pool wider
 * than the final `k` gives BM25 real corpus statistics and lets MMR pick from
 * beyond the pure-vector top-k.
 */
export const CANDIDATE_POOL = MEMORY_POLICY_DEFAULTS.default.candidatePool;
/** Marks injected notes so they're recognizable in the transcript. */
export const MEMORY_MARKER = "⟦sypi-memory⟧";
/** Session-entry customType for the post-compaction re-search injection. */
export const RESEARCH_TYPE = "sypi.memory.research";
/** How many recent notes bare `/memory` lists. */
export const LIST_LIMIT = 10;
/** Result cap for `/memory <query>` (matches the tool's search default). */
export const SEARCH_K = 5;
function resolveNamespace(cwd, scope) {
  return scope === "global" ? GLOBAL_NAMESPACE : projectStateKey(cwd);
}
/** Embed and store one fact. Returns its id (for a later `forget`). */
export async function opAdd(deps, cwd, text, scope, source) {
  const namespace = resolveNamespace(cwd, scope);
  const [vector] = await deps.embedder.embedDocuments([text]);
  if (vector === undefined) throw new Error("embedder returned no vector");
  const id = randomUUID();
  const record = {
    id,
    namespace,
    text,
    createdAt: Date.now(),
    ...(source !== undefined ? { source } : {}),
  };
  deps.store.add(record, vector);
  return { id, namespace };
}
/**
 * Hybrid semantic search across the project + global namespaces: overfetch a
 * vector candidate pool, then rerank by the blended vector+BM25 score with
 * source weights and recency decay. No injection floor here: an
 * explicit search should surface whatever it can.
 */
export async function opSearch(deps, cwd, query, k, opts = {}) {
  const vector = await deps.embedder.embedQuery(query);
  const candidates = deps.store.search(
    namespacesFor(cwd),
    vector,
    Math.max(opts.candidatePool ?? CANDIDATE_POOL, k),
  );
  return rankHybrid(candidates, query, {
    k,
    now: opts.now ?? Date.now(),
    mmr: opts.mmr ?? false,
    mmrLambda: opts.mmrLambda ?? MMR_LAMBDA,
  });
}
/** Recent notes across the project + global namespaces, newest first, capped. */
export function opList(deps, cwd, limit) {
  const notes = namespacesFor(cwd).flatMap((namespace) => deps.store.list(namespace));
  return notes.toSorted((a, b) => b.createdAt - a.createdAt).slice(0, Math.max(0, limit));
}
export function opForget(deps, cwd, id) {
  return deps.store.forget(id, namespacesFor(cwd));
}
/**
 * Where a recalled fact came from, or "unknown" provenance for an older fact.
 * Scoped to the caller's own namespaces, so op:why can't probe another
 * project's store across the namespace boundary.
 */
export function opWhy(deps, cwd, id) {
  const record = deps.store.get(id);
  if (record === undefined) return undefined;
  if (!namespacesFor(cwd).includes(record.namespace)) return undefined;
  const sessionId = record.source?.sessionId;
  return {
    id: record.id,
    timestamp: record.createdAt,
    trigger: record.source?.trigger ?? "unknown",
    ...(sessionId !== undefined ? { sessionId } : {}),
  };
}
/**
 * Top-k notes above the hybrid injection floor for the current turn's query.
 * All local, no per-turn token cost.
 */
export async function retrieve(deps, cwd, query, k, opts = {}) {
  const namespaces = namespacesFor(cwd);
  if (deps.store.count(namespaces) === 0) return [];
  const vector = await deps.embedder.embedQuery(query);
  const candidates = deps.store.search(
    namespaces,
    vector,
    Math.max(opts.candidatePool ?? CANDIDATE_POOL, k),
  );
  return rankHybrid(candidates, query, {
    k,
    floor: opts.floor ?? INJECT_FLOOR,
    now: opts.now ?? Date.now(),
    mmr: opts.mmr ?? false,
    mmrLambda: opts.mmrLambda ?? MMR_LAMBDA,
  });
}
function textOfParts(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const part of content) {
    if (
      typeof part === "object" &&
      part !== null &&
      part.type === "text" &&
      typeof part.text === "string"
    ) {
      parts.push(part.text);
    }
  }
  return parts.join("\n");
}
/** The most recent user message's text, or "" if none. */
export function lastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message === undefined || message.role !== "user") continue;
    if (!("content" in message)) continue;
    return textOfParts(message.content);
  }
  return "";
}
/** Render retrieved notes as an injected user message body. */
export function formatInjection(hits) {
  const lines = hits.map((hit) => `- ${hit.text}`);
  return `${MEMORY_MARKER} Relevant saved notes:\n${lines.join("\n")}`;
}
/**
 * Turn each ranked recall into an independently admitted append. Byte length is
 * a conservative upper bound for token count, so admission never under-reserves.
 */
export function recallAppends(hits, timestamp) {
  return hits.map((hit, index) => {
    const content = index === 0 ? formatInjection([hit]) : `- ${hit.text}`;
    return {
      id: `memory:recall:${hit.id}`,
      source: "sypi-memory",
      kind: "memory",
      content: { role: "user", content, timestamp },
      required: false,
      value: hits.length - index,
      worstCaseTokens: Buffer.byteLength(content, "utf8"),
    };
  });
}
const parameters = Type.Object({
  op: Type.Union(
    [Type.Literal("add"), Type.Literal("search"), Type.Literal("forget"), Type.Literal("why")],
    {
      description:
        "add: save a note · search: recall notes · forget: delete a note by id · " +
        "why: show where a recalled note came from (session, time, trigger)",
    },
  ),
  text: Type.Optional(Type.String({ description: "The note to save (op:add)" })),
  query: Type.Optional(Type.String({ description: "What to recall (op:search)" })),
  id: Type.Optional(
    Type.String({ description: "Note id to delete (op:forget) or trace (op:why)" }),
  ),
  scope: Type.Optional(
    Type.Union([Type.Literal("project"), Type.Literal("global")], {
      description: "add scope: project-local (default) or global (all projects)",
    }),
  ),
  k: Type.Optional(Type.Number({ description: "Max results (op:search, default 5)" })),
});
function ok(text, details) {
  return { content: [{ type: "text", text }], details };
}
function fail(message) {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}
/** Render provenance for op:why: trigger · session · ISO timestamp. */
function formatWhy(why) {
  const when = new Date(why.timestamp).toISOString();
  return `origin: ${why.trigger} · session ${why.sessionId ?? "unknown"} · ${when}`;
}
/** Wire the `memory` tool + `/memory` command + context hook onto SyPi, using injected deps. */
export function registerMemory(api, getDeps, capture, dream, failures) {
  registerMemorySettings(api);
  api.registerTool({
    ...toolCardRenderers("memory", genericToolCard({ target: (args) => strArg(args, "op") ?? "" })),
    name: "memory",
    label: "Memory",
    description:
      "Local vector memory. op:add saves a note (scope project|global); " +
      "op:search recalls notes by meaning; op:forget deletes a note by id. " +
      "Relevant notes are also auto-injected into context each turn.",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const deps = await getDeps(ctx);
      try {
        if (params.op === "add") {
          if (params.text === undefined || params.text.trim() === "") {
            return fail("op:add requires non-empty text");
          }
          const sessionId = sessionIdOf(ctx);
          const source = {
            trigger: "manual",
            ...(sessionId !== undefined ? { sessionId } : {}),
          };
          const { id, namespace } = await opAdd(deps, ctx.cwd, params.text, params.scope, source);
          return ok(`saved to ${namespace} (id ${id})`, { op: "add", id, namespace });
        }
        if (params.op === "why") {
          if (params.id === undefined || params.id.trim() === "") {
            return fail("op:why requires an id");
          }
          const why = opWhy(deps, ctx.cwd, params.id);
          if (why === undefined) return fail(`no note with id ${params.id}`);
          return ok(formatWhy(why), { op: "why", id: why.id });
        }
        if (params.op === "search") {
          if (params.query === undefined || params.query.trim() === "") {
            return fail("op:search requires a query");
          }
          // Search results enter model context too, so scan them like an injection.
          const hits = sanitizeForInjection(
            await opSearch(deps, ctx.cwd, params.query, params.k ?? 5),
          );
          const body =
            hits.length === 0
              ? "no matching notes"
              : hits.map((hit) => `${hit.score.toFixed(2)}  ${hit.id}  ${hit.text}`).join("\n");
          return ok(body, { op: "search", count: hits.length });
        }
        if (params.id === undefined || params.id.trim() === "") {
          return fail("op:forget requires an id");
        }
        const removed = opForget(deps, ctx.cwd, params.id);
        return ok(removed ? `forgot ${params.id}` : `no note with id ${params.id}`, {
          op: "forget",
          count: removed ? 1 : 0,
        });
      } catch (error) {
        // The declared "feature disabled" answer, in the same words /memory
        // warns with, instead of a raw embedder stack.
        if (error instanceof EmbedderUnavailableError) return fail(error.message);
        throw error;
      }
    },
  });
  const commandScopes = new WeakMap();
  const commandDeps = async (ctx) => {
    const deps = await getDeps(ctx);
    const scoped = { ...deps };
    commandScopes.set(scoped, namespacesFor(ctx.cwd));
    return scoped;
  };
  registerMemoryCommand(
    api,
    commandDeps,
    {
      add: opAdd,
      list: opList,
      search: opSearch,
      forget: (deps, id) => deps.store.forget(id, commandScopes.get(deps) ?? []),
    },
    LIST_LIMIT,
    SEARCH_K,
  );
  api.on("context", async (event, ctx) => {
    try {
      const query = lastUserText(event.messages);
      if (query.trim() === "") return undefined;
      const deps = await getDeps(ctx);
      const settings = resolveMemoryRuntimeSettings(ctx);
      const hits = await retrieve(deps, ctx.cwd, query, settings.retrieveK, {
        candidatePool: settings.candidatePool,
        floor: settings.injectionFloor,
      });
      if (hits.length === 0) return undefined;
      // Injection-time prompt-injection scan (scan.ts): a poisoned note becomes
      // a [BLOCKED: <class>] placeholder here; the on-disk store is untouched.
      return {
        contextAppends: recallAppends(sanitizeForInjection(hits), Date.now()),
      };
    } catch {
      // Memory is best-effort context: never break a turn if it fails.
      return undefined;
    }
  });
  // Post-compaction re-search. A lossy summary can drop facts that are
  // still in the durable store; opt-in via `memory.reSearch`, run the SAME
  // `retrieve()` against the fresh summary (the new leading context) and inject
  // the recovered notes so they're back next turn. Only fires at compaction
  // time (not per-turn), so the default path pays nothing new.
  api.on("session_compact", async (event, ctx) => {
    const settings = resolveMemoryRuntimeSettings(ctx);
    if (!settings.reSearch) return;
    try {
      const summary = event.compactionEntry.summary;
      if (summary.trim() === "") return;
      const deps = await getDeps(ctx);
      const hits = await retrieve(deps, ctx.cwd, summary, settings.retrieveK, {
        candidatePool: settings.candidatePool,
        floor: settings.injectionFloor,
      });
      if (hits.length === 0) return;
      api.sendMessage({
        customType: RESEARCH_TYPE,
        content: formatInjection(sanitizeForInjection(hits)),
        display: false,
        details: undefined,
      });
    } catch {
      // Best-effort recovery: never break the post-compaction turn.
    }
  });
  // Auto-capture is opt-in; only wire the boundary hooks when configured.
  if (capture !== undefined) wireCapture(api, getDeps, capture);
  // Dream consolidation is opt-in; only wire the boundary hook when configured.
  if (dream !== undefined) wireDream(api, getDeps, dream);
  // Failure memory is always on: ~0 standing cost, no LLM. Tests inject a
  // temp-path store + clock; production defaults to the shared memory dir.
  wireFailures(
    api,
    failures ?? { store: new FailureStore(join(extensionStateDir("memory"), "failures.json")) },
  );
}
function dependencyCacheKey(ctx) {
  const raw = ctx.readScopedSettings("memory")?.["localEmbedder"];
  if (raw === undefined || raw === false) return "default";
  if (raw === true) {
    return JSON.stringify([
      "local",
      DEFAULT_LOCAL_EMBEDDER_MODULE,
      DEFAULT_LOCAL_EMBEDDER_FOOTPRINT_BYTES,
    ]);
  }
  if (typeof raw !== "object" || raw === null) return "default";
  const settings = raw;
  const moduleSpec =
    typeof settings["module"] === "string" && settings["module"] !== ""
      ? settings["module"]
      : DEFAULT_LOCAL_EMBEDDER_MODULE;
  const footprintMb = settings["footprintMb"];
  const footprintBytes =
    typeof footprintMb === "number" && Number.isFinite(footprintMb) && footprintMb > 0
      ? footprintMb * 1024 * 1024
      : DEFAULT_LOCAL_EMBEDDER_FOOTPRINT_BYTES;
  return JSON.stringify(["local", moduleSpec, footprintBytes]);
}
/** Build a reader that shares storage but keys context-dependent embedders by settings. */
export function createMemoryDepsReader(overrides = {}) {
  const open = overrides.open ?? openStore;
  const resolve = overrides.resolve ?? resolveEmbedderChecked;
  const stateDir = overrides.stateDir ?? (() => extensionStateDir("memory"));
  let opened;
  const cached = new Map();
  return async (ctx) => {
    const key = dependencyCacheKey(ctx);
    let pending = cached.get(key);
    if (pending === undefined) {
      opened ??= open(join(stateDir(), "memory.db"), BGE_SMALL_DIM);
      pending = (async () => {
        const [storeResult, embedderResult] = await Promise.all([
          opened,
          resolve(localEmbedderOptions(ctx)),
        ]);
        const notices = [storeResult.notice, embedderResult.notice].filter(
          (line) => line !== undefined,
        );
        return notices.length === 0
          ? { store: storeResult.store, embedder: embedderResult.embedder }
          : {
              store: storeResult.store,
              embedder: embedderResult.embedder,
              notice: notices.join("\n"),
            };
      })();
      cached.set(key, pending);
    }
    try {
      return await pending;
    } catch (error) {
      if (cached.get(key) === pending) cached.delete(key);
      throw error;
    }
  };
}
const realDeps = createMemoryDepsReader();
export default function (api) {
  // Auto-capture grows the store; dream curates it. Both default to the
  // production seams: the host's bounded query (`ctx.cheapQuery`) and the live
  // memory profile toggles (`autoCapture` / `dream`, both OFF by default).
  registerMemory(api, realDeps, {}, {});
}
