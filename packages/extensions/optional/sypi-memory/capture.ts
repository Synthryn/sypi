/**
 * sypi-memory/capture — the growth engine.
 *
 * The store only grows when the model chooses to call `memory op:add`, which it
 * rarely does. This module grows it AUTOMATICALLY: at a session boundary
 * (shutdown / pre-compaction) it reads the recent transcript, runs ONE cheap-LLM
 * pass (the host's bounded query seam) to extract a bounded list of durable
 * facts, semantically dedups them against what's already stored, and saves the
 * rest through the same bge-small + sqlite-vec store. No per-turn token cost:
 * the only LLM call happens at the boundary, on the cheapest authed provider.
 *
 * The LLM's output is UNTRUSTED: it is fence-stripped, JSON-parsed, Typebox-
 * validated, and hard-capped (fact count + per-fact char length) before anything
 * touches the store. Every failure path is a safe no-op: capture must never
 * break a shutdown or a compaction.
 */
import { randomUUID } from "node:crypto";
import { Type } from "typebox";
import { Check } from "typebox/value";
import type { CheapQueryOptions } from "@synthryn/sypi-coding-agent/extension-api";
import { projectStateKey } from "@synthryn/sypi-coding-agent/extension-api";
import type { Embedder } from "./embed.ts";
import { NEUTRAL_IMPORTANCE } from "./score.ts";
import { GLOBAL_NAMESPACE, type MemorySource, type MemoryStore } from "./store.ts";

/** Injected durable-memory dependencies shared by the extension's operations. */
export interface MemoryDeps {
  store: MemoryStore;
  embedder: Embedder;
  /** One line per declared degradation for the human-facing memory surface. */
  notice?: string;
}

/** The cheap-LLM primitive from the host, injectable for tests. */
export type CheapQueryFn = (
  prompt: string,
  opts?: CheapQueryOptions,
) => Promise<string | undefined>;

/**
 * The session file's basename without its `.jsonl` extension. Feature-detected
 * defensively, since the host context shape varies across versions.
 */
export function sessionIdOf(ctx: { sessionManager?: unknown }): string | undefined {
  const sessionManager = ctx.sessionManager;
  if (typeof sessionManager !== "object" || sessionManager === null) return undefined;
  const getFile = (sessionManager as { getSessionFile?: unknown }).getSessionFile;
  if (typeof getFile !== "function") return undefined;
  try {
    const file: unknown = (getFile as () => unknown).call(sessionManager);
    if (typeof file !== "string" || file === "") return undefined;
    const base = file.split("/").pop() ?? file;
    return base.replace(/\.jsonl$/, "");
  } catch {
    return undefined;
  }
}

/** Max facts accepted from one extraction pass (bounds the untrusted output). */
export const MAX_FACTS = 12;
/** Per-fact char cap: a durable fact is a sentence, not a paragraph. */
export const FACT_MAX_CHARS = 240;
/** Shortest string worth storing as a fact. */
export const FACT_MIN_CHARS = 4;
/** Cosine at/above which a candidate is treated as already-known (skip). */
export const DEDUP_THRESHOLD = 0.92;
/** Transcript is truncated to the most recent messages before extraction. */
export const TRANSCRIPT_MAX_MESSAGES = 40;
/** Hard char cap on the transcript handed to the cheap model. */
export const TRANSCRIPT_MAX_CHARS = 12_000;

/** A durable fact the extractor wants to persist. */
export interface CapturedFact {
  text: string;
  scope: "project" | "global";
  /** Write-time importance in [0,1], rated in the same pass; neutral if absent. */
  importance: number;
}

/** A minimal message view: whatever the `context` hook hands us each turn. */
export interface MessageLike {
  role: string;
  content?: unknown;
}

const EXTRACTION_SCHEMA = Type.Object({
  facts: Type.Array(
    Type.Object({
      text: Type.String(),
      scope: Type.Optional(Type.Union([Type.Literal("project"), Type.Literal("global")])),
      importance: Type.Optional(Type.Number()),
    }),
  ),
});

const SYSTEM_PROMPT =
  "You distill a coding-session transcript into durable facts worth remembering " +
  "across future sessions: project conventions, commands, architecture decisions, " +
  "config values, tooling choices, and stable user preferences. IGNORE ephemeral " +
  "chatter, one-off questions, transient state, and anything already obvious from " +
  "the code. Return STRICT JSON only, no prose, no code fences: " +
  '{"facts":[{"text":"<one durable fact>","scope":"project"|"global","importance":<0..1>}]}. ' +
  'Use scope "global" only for facts true across every project (a personal ' +
  'preference or a cross-project tool); otherwise "project". Rate "importance" ' +
  "from 0 (trivial) to 1 (critical / load-bearing) by how much recalling the fact " +
  "later would matter; use 0.5 if unsure. If nothing is worth saving, return " +
  '{"facts":[]}.';

function textOfContent(content: unknown): string {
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

/**
 * Render the recent transcript as `role: text` lines, bounded to the last
 * {@link TRANSCRIPT_MAX_MESSAGES} messages and {@link TRANSCRIPT_MAX_CHARS}
 * characters (newest kept), so a long session never balloons the prompt.
 */
export function buildTranscript(messages: readonly MessageLike[]): string {
  const recent = messages.slice(-TRANSCRIPT_MAX_MESSAGES);
  const lines: string[] = [];
  for (const message of recent) {
    const body = textOfContent(message.content).trim();
    if (body === "") continue;
    lines.push(`${message.role}: ${body}`);
  }
  const joined = lines.join("\n");
  return joined.length > TRANSCRIPT_MAX_CHARS ? joined.slice(-TRANSCRIPT_MAX_CHARS) : joined;
}

function stripFences(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (fenced?.[1] ?? raw).trim();
  // Salvage a JSON object embedded in surrounding prose.
  const first = body.indexOf("{");
  const last = body.lastIndexOf("}");
  if (first === -1 || last === -1 || last < first) return body;
  return body.slice(first, last + 1);
}

/**
 * Untrusted model output: any malformed / oversized / off-schema entry is
 * dropped rather than throwing, since capture must never break a shutdown.
 */
export function parseExtractedFacts(raw: string): CapturedFact[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFences(raw));
  } catch {
    return [];
  }
  if (!Check(EXTRACTION_SCHEMA, parsed)) return [];
  const out: CapturedFact[] = [];
  const seen = new Set<string>();
  for (const entry of parsed.facts) {
    const text = entry.text.trim().slice(0, FACT_MAX_CHARS).trim();
    if (text.length < FACT_MIN_CHARS) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      text,
      scope: entry.scope ?? "project",
      importance: clampImportance(entry.importance),
    });
    if (out.length >= MAX_FACTS) break;
  }
  return out;
}

/** Untrusted importance → [0,1]; anything missing or non-finite is neutral. */
function clampImportance(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return NEUTRAL_IMPORTANCE;
  return Math.min(1, Math.max(0, value));
}

function namespaceFor(cwd: string, scope: "project" | "global"): string {
  return scope === "global" ? GLOBAL_NAMESPACE : projectStateKey(cwd);
}

/** Deps the capture pipeline writes through (the extension's existing store). */
export interface CaptureDeps {
  store: MemoryStore;
  embedder: Embedder;
}

/** Options for {@link captureSession}: a clock seam plus write-time provenance. */
export interface CaptureOptions {
  now?: () => number;
  /** Provenance stamped on every fact this pass writes. */
  source?: MemorySource;
}

/**
 * Extract, dedup, store. Skips a fact whose top cosine against the target
 * namespace is ≥ {@link DEDUP_THRESHOLD}, so repeat runs don't bloat the store.
 */
export async function captureSession(
  deps: CaptureDeps,
  cheapQuery: CheapQueryFn,
  cwd: string,
  messages: readonly MessageLike[],
  opts: CaptureOptions = {},
): Promise<CapturedFact[]> {
  const transcript = buildTranscript(messages);
  if (transcript.trim() === "") return [];
  const raw = await cheapQuery(`Session transcript:\n\n${transcript}`, {
    system: SYSTEM_PROMPT,
    maxChars: 4000,
  });
  if (raw === undefined) return [];
  const facts = parseExtractedFacts(raw);
  if (facts.length === 0) return [];

  const now = opts.now ?? Date.now;
  const source = opts.source ?? { trigger: "capture" };
  const added: CapturedFact[] = [];
  for (const fact of facts) {
    const namespace = namespaceFor(cwd, fact.scope);
    const [vector] = await deps.embedder.embedDocuments([fact.text]);
    if (vector === undefined) continue;
    // Newly-added facts land in the store immediately, so this same search also
    // catches near-duplicates earlier in this very batch.
    const [top] = deps.store.search([namespace], vector, 1);
    if (top !== undefined && top.score >= DEDUP_THRESHOLD) continue;
    deps.store.add(
      {
        id: randomUUID(),
        namespace,
        text: fact.text,
        createdAt: now(),
        importance: fact.importance,
        source,
      },
      vector,
    );
    added.push(fact);
  }
  return added;
}
