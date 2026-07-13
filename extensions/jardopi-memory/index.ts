/**
 * jardopi-memory — local vector memory (PLAN ext #12).
 *
 * One `memory` tool (op: add | search | forget) plus a `context` hook that
 * auto-retrieves the top-k relevant notes each turn and prepends them — bounded
 * to top-k, never the whole store. Facts are namespaced by project slug (with a
 * shared `global` namespace), embedded with bge-small-en-v1.5, and stored in a
 * single sqlite-vec file under `~/.pi/agent/jardopi/memory/`. Nothing is ever
 * written into the user's repo (L3). The store/embedder are injected so the
 * whole surface is testable without a model download.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { projectSlug, stateDir } from "../../core/index.ts";
import { BGE_SMALL_DIM, createFastEmbedder, type Embedder } from "./embed.ts";
import { GLOBAL_NAMESPACE, type MemoryStore, type SearchHit, SqliteVecStore } from "./store.ts";

/** How many notes the context hook injects per turn. */
export const RETRIEVE_K = 3;
/** Minimum similarity for a note to be worth auto-injecting. */
export const INJECT_FLOOR = 0.1;
/** Marks injected notes so they're recognizable in the transcript. */
export const MEMORY_MARKER = "⟦jardopi-memory⟧";

export interface MemoryDeps {
  store: MemoryStore;
  embedder: Embedder;
}

/** The namespaces a project reads from: its own slug plus the global bucket. */
export function namespacesFor(cwd: string): string[] {
  return [projectSlug(cwd), GLOBAL_NAMESPACE];
}

function resolveNamespace(cwd: string, scope: "project" | "global" | undefined): string {
  return scope === "global" ? GLOBAL_NAMESPACE : projectSlug(cwd);
}

export interface AddResult {
  id: string;
  namespace: string;
}

/** Embed and store one fact. Returns its id (for a later `forget`). */
export async function opAdd(
  deps: MemoryDeps,
  cwd: string,
  text: string,
  scope: "project" | "global" | undefined,
): Promise<AddResult> {
  const namespace = resolveNamespace(cwd, scope);
  const [vector] = await deps.embedder.embedDocuments([text]);
  if (vector === undefined) throw new Error("embedder returned no vector");
  const id = randomUUID();
  deps.store.add({ id, namespace, text, createdAt: Date.now() }, vector);
  return { id, namespace };
}

/** Semantic search across the project + global namespaces. */
export async function opSearch(
  deps: MemoryDeps,
  cwd: string,
  query: string,
  k: number,
): Promise<SearchHit[]> {
  const vector = await deps.embedder.embedQuery(query);
  return deps.store.search(namespacesFor(cwd), vector, k);
}

/** Forget one fact by id. */
export function opForget(deps: MemoryDeps, id: string): boolean {
  return deps.store.forget(id);
}

/** Top-k notes above the injection floor for the current turn's query. */
export async function retrieve(
  deps: MemoryDeps,
  cwd: string,
  query: string,
  k: number,
): Promise<SearchHit[]> {
  const namespaces = namespacesFor(cwd);
  if (deps.store.count(namespaces) === 0) return [];
  const vector = await deps.embedder.embedQuery(query);
  return deps.store.search(namespaces, vector, k).filter((hit) => hit.score >= INJECT_FLOOR);
}

interface MessageLike {
  role: string;
}

function textOfParts(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (
      typeof part === "object" &&
      part !== null &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
    ) {
      parts.push((part as { text: string }).text);
    }
  }
  return parts.join("\n");
}

/** The most recent user message's text, or "" if none. */
export function lastUserText(messages: readonly MessageLike[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message === undefined || message.role !== "user") continue;
    if (!("content" in message)) continue;
    return textOfParts((message as { content: unknown }).content);
  }
  return "";
}

/** Render retrieved notes as an injected user message body. */
export function formatInjection(hits: readonly SearchHit[]): string {
  const lines = hits.map((hit) => `- ${hit.text}`);
  return `${MEMORY_MARKER} Relevant saved notes:\n${lines.join("\n")}`;
}

const parameters = Type.Object({
  op: Type.Union([Type.Literal("add"), Type.Literal("search"), Type.Literal("forget")], {
    description: "add: save a note · search: recall notes · forget: delete a note by id",
  }),
  text: Type.Optional(Type.String({ description: "The note to save (op:add)" })),
  query: Type.Optional(Type.String({ description: "What to recall (op:search)" })),
  id: Type.Optional(Type.String({ description: "Note id to delete (op:forget)" })),
  scope: Type.Optional(
    Type.Union([Type.Literal("project"), Type.Literal("global")], {
      description: "add scope: project-local (default) or global (all projects)",
    }),
  ),
  k: Type.Optional(Type.Number({ description: "Max results (op:search, default 5)" })),
});

interface MemoryDetails {
  op: string;
  count?: number;
  id?: string;
  namespace?: string;
}

function ok(
  text: string,
  details: MemoryDetails,
): {
  content: Array<{ type: "text"; text: string }>;
  details: MemoryDetails;
} {
  return { content: [{ type: "text", text }], details };
}

function fail(message: string): {
  content: Array<{ type: "text"; text: string }>;
  details: undefined;
  isError: true;
} {
  return { content: [{ type: "text", text: message }], details: undefined, isError: true };
}

/** Wire the `memory` tool + context hook onto Pi, using injected deps. */
export function registerMemory(pi: ExtensionAPI, getDeps: () => Promise<MemoryDeps>): void {
  pi.registerTool({
    name: "memory",
    label: "Memory",
    description:
      "Local vector memory. op:add saves a note (scope project|global); " +
      "op:search recalls notes by meaning; op:forget deletes a note by id. " +
      "Relevant notes are also auto-injected into context each turn.",
    parameters,
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const deps = await getDeps();
      if (params.op === "add") {
        if (params.text === undefined || params.text.trim() === "") {
          return fail("op:add requires non-empty text");
        }
        const { id, namespace } = await opAdd(deps, ctx.cwd, params.text, params.scope);
        return ok(`saved to ${namespace} (id ${id})`, { op: "add", id, namespace });
      }
      if (params.op === "search") {
        if (params.query === undefined || params.query.trim() === "") {
          return fail("op:search requires a query");
        }
        const hits = await opSearch(deps, ctx.cwd, params.query, params.k ?? 5);
        const body =
          hits.length === 0
            ? "no matching notes"
            : hits.map((hit) => `${hit.score.toFixed(2)}  ${hit.id}  ${hit.text}`).join("\n");
        return ok(body, { op: "search", count: hits.length });
      }
      if (params.id === undefined || params.id.trim() === "") {
        return fail("op:forget requires an id");
      }
      const removed = opForget(deps, params.id);
      return ok(removed ? `forgot ${params.id}` : `no note with id ${params.id}`, {
        op: "forget",
        count: removed ? 1 : 0,
      });
    },
  });

  pi.on("context", async (event, ctx) => {
    try {
      const query = lastUserText(event.messages);
      if (query.trim() === "") return undefined;
      const deps = await getDeps();
      const hits = await retrieve(deps, ctx.cwd, query, RETRIEVE_K);
      if (hits.length === 0) return undefined;
      return {
        messages: [
          { role: "user", content: formatInjection(hits), timestamp: Date.now() },
          ...event.messages,
        ],
      };
    } catch {
      // Memory is best-effort context — never break a turn if it fails.
      return undefined;
    }
  });
}

let cached: Promise<MemoryDeps> | undefined;

function realDeps(): Promise<MemoryDeps> {
  cached ??= (async () => {
    const store = SqliteVecStore.open(join(stateDir("memory"), "memory.db"), BGE_SMALL_DIM);
    const embedder = createFastEmbedder();
    return { store, embedder };
  })();
  return cached;
}

export default function (pi: ExtensionAPI): void {
  registerMemory(pi, realDeps);
}
