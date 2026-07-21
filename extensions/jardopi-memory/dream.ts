/**
 * jardopi-memory/dream — consolidation, the CURATION pass.
 *
 * Capture makes the store GROW; left alone it accretes near-duplicate,
 * scattered facts and search quality decays. Dream is the counterweight: a
 * gated background pass that clusters near-duplicate facts, merges each cluster
 * into one consolidated fact (with an optional topic heading), re-embeds the
 * merged text, and prunes the originals — curate, not grow.
 *
 * Two gates keep it cheap and rare: at least `minHours` of wall-clock AND at
 * least `minSessions` sessions must have elapsed since the last run. A lock file
 * (with a stale-takeover TTL, so a crashed run self-heals) means two passes can
 * never overlap. The ONE LLM call is core `cheapQuery` on the cheapest authed
 * provider; its output is UNTRUSTED — fence-stripped, JSON-parsed, Typebox-
 * validated, and hard-bounded (cluster count, members, merged length, in-range
 * indices) before anything touches the store.
 *
 * NO DATA LOSS is the invariant: a merged fact is WRITTEN FORWARD before its
 * originals are forgotten, and a "cluster" of fewer than two known facts is
 * dropped — so a fact is never deleted without its content surviving in a
 * replacement. Every failure path (no auth, timeout, malformed output, too few
 * facts) is a safe no-op — dream must never break a shutdown.
 */
import { randomUUID } from "node:crypto";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { Type } from "typebox";
import { Check } from "typebox/value";
import type { CheapQueryFn } from "./capture.ts";
import { FACT_MAX_CHARS, FACT_MIN_CHARS } from "./capture.ts";
import type { Embedder } from "./embed.ts";
import { sanitizeForInjection } from "./scan.ts";
import type { MemoryRecord, MemoryStore } from "./store.ts";

/** Default: min wall-clock hours since the last dream run before another may fire. */
export const DREAM_MIN_HOURS = 4;
/** Default: min sessions since the last dream run before another may fire. */
export const DREAM_MIN_SESSIONS = 3;
/** Default stale-lock TTL: a lock older than this belongs to a crashed run and is reclaimed. */
export const DREAM_STALE_LOCK_MS = 30 * 60 * 1000;
/** Fewer facts than this in scope isn't worth a consolidation pass. */
export const DREAM_MIN_FACTS = 4;
/** Hard cap on facts handed to the model in one pass (bounds prompt size). */
export const MAX_DREAM_FACTS = 80;
/** Hard cap on clusters accepted from one pass (bounds the untrusted output). */
export const MAX_DREAM_CLUSTERS = 24;
/** Hard cap on member facts per cluster. */
export const MAX_CLUSTER_MEMBERS = 12;

const SYSTEM_PROMPT =
  "You curate a list of durable, numbered memory facts from a coding agent. Find " +
  "groups of facts that are NEAR-DUPLICATES or cover the SAME narrow topic, and " +
  "merge each group into ONE consolidated fact that preserves every distinct " +
  "detail from its members — losing information is not allowed. Only group facts " +
  "that genuinely say the same thing; leave unrelated facts alone (do not group " +
  "them). Return STRICT JSON only, no prose, no code fences: " +
  '{"clusters":[{"members":[<fact numbers>],"topic":"<short heading>","text":"<merged fact>"}]}. ' +
  "Each cluster MUST list at least two fact numbers, and a fact number may appear " +
  'in at most one cluster. If nothing should be merged, return {"clusters":[]}.';

/** Public alias so a caller (index wiring) can reference the prompt if needed. */
export const DREAM_SYSTEM_PROMPT = SYSTEM_PROMPT;

// ── gate ────────────────────────────────────────────────────────────────────

/** Persisted dream bookkeeping (under `~/.pi/agent/jardopi/memory/`, L3). */
export interface DreamState {
  /** Epoch ms of the last successful dream run (0 = never). */
  lastRunAt: number;
  /** Sessions elapsed since the last run; reset to 0 on a run. */
  sessionsSinceRun: number;
}

/** The two gate thresholds. */
export interface DreamGateConfig {
  minHours: number;
  minSessions: number;
}

const DREAM_STATE_SCHEMA = Type.Object({
  lastRunAt: Type.Number(),
  sessionsSinceRun: Type.Number(),
});

/** Both gates must open: enough wall-clock hours AND enough sessions since last run. */
export function dreamGateOpen(state: DreamState, now: number, cfg: DreamGateConfig): boolean {
  const hoursSince = (now - state.lastRunAt) / 3_600_000;
  return hoursSince >= cfg.minHours && state.sessionsSinceRun >= cfg.minSessions;
}

/** Read dream state; a missing or corrupt file yields fresh state (never throws). */
export function readDreamState(path: string): DreamState {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (Check(DREAM_STATE_SCHEMA, parsed)) return parsed;
  } catch {
    // Missing (first run) or corrupt — start fresh rather than crash a shutdown.
  }
  return { lastRunAt: 0, sessionsSinceRun: 0 };
}

/** Write dream state atomically (temp file + rename), matching state.json conventions. */
export function writeDreamState(path: string, state: DreamState): void {
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state)}\n`);
  renameSync(tmp, path);
}

// ── lock ──────────────────────────────────────────────────────────────────

/** On-disk dream lock: who holds it and since when. */
export interface DreamLock {
  pid: number;
  startedAt: number;
}

const DREAM_LOCK_SCHEMA = Type.Object({
  pid: Type.Number(),
  startedAt: Type.Number(),
});

function readDreamLock(path: string): DreamLock | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (Check(DREAM_LOCK_SCHEMA, parsed)) return parsed;
  } catch {
    // Missing or corrupt lock — treat as no lock held.
  }
  return undefined;
}

/**
 * Take the dream lock, or refuse. A lock younger than `ttlMs` is a live pass and
 * blocks (returns false); a missing or stale lock (a crashed run's leftover) is
 * (re)claimed and the lock is written with this run's pid + start time.
 */
export function acquireDreamLock(path: string, now: number, ttlMs: number): boolean {
  const existing = readDreamLock(path);
  if (existing !== undefined && now - existing.startedAt < ttlMs) return false;
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify({ pid: process.pid, startedAt: now })}\n`);
  renameSync(tmp, path);
  return true;
}

/** Release the dream lock (best-effort; a missing lock is fine). */
export function releaseDreamLock(path: string): void {
  try {
    rmSync(path, { force: true });
  } catch {
    // Best-effort — a lock we can't remove is reclaimed later via the stale TTL.
  }
}

// ── consolidation ────────────────────────────────────────────────────────────

/** A validated merge instruction: fact indices to fold into one `text`. */
export interface DreamCluster {
  members: number[];
  text: string;
}

const DREAM_SCHEMA = Type.Object({
  clusters: Type.Array(
    Type.Object({
      members: Type.Array(Type.Number()),
      text: Type.String(),
      topic: Type.Optional(Type.String()),
    }),
  ),
});

function stripFences(raw: string): string {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = (fenced?.[1] ?? raw).trim();
  const first = body.indexOf("{");
  const last = body.lastIndexOf("}");
  if (first === -1 || last === -1 || last < first) return body;
  return body.slice(first, last + 1);
}

/**
 * Parse + validate + bound the model's raw clustering into clean merge
 * instructions. Untrusted input: any malformed / off-schema output collapses to
 * `[]`. Member indices are truncated to integers, kept only when in `[0,
 * factCount)`, de-duplicated within and ACROSS clusters (a fact merges once),
 * and a cluster with fewer than two surviving members is dropped — the guard
 * that no lone fact is ever deleted. Merged text carries an optional topic
 * heading, is length-capped, and clusters are hard-capped in count.
 */
export function parseDreamClusters(raw: string, factCount: number): DreamCluster[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFences(raw));
  } catch {
    return [];
  }
  if (!Check(DREAM_SCHEMA, parsed)) return [];
  const out: DreamCluster[] = [];
  const used = new Set<number>();
  for (const cluster of parsed.clusters) {
    if (out.length >= MAX_DREAM_CLUSTERS) break;
    const members: number[] = [];
    const seen = new Set<number>();
    for (const value of cluster.members) {
      if (!Number.isFinite(value)) continue;
      const idx = Math.trunc(value);
      if (idx < 0 || idx >= factCount) continue;
      if (seen.has(idx) || used.has(idx)) continue;
      seen.add(idx);
      members.push(idx);
      if (members.length >= MAX_CLUSTER_MEMBERS) break;
    }
    if (members.length < 2) continue;
    const topic = cluster.topic?.trim() ?? "";
    let text = cluster.text.trim();
    if (topic !== "" && !text.toLowerCase().startsWith(topic.toLowerCase())) {
      text = `${topic}: ${text}`;
    }
    text = text.slice(0, FACT_MAX_CHARS).trim();
    if (text.length < FACT_MIN_CHARS) continue;
    for (const idx of members) used.add(idx);
    out.push({ members, text });
  }
  return out;
}

/** Deps the dream pass reads/writes through (the extension's existing store). */
export interface DreamDeps {
  store: MemoryStore;
  embedder: Embedder;
}

/** Options for {@link dreamConsolidate} — clock + min-facts seams for tests. */
export interface DreamOptions {
  now?: () => number;
  minFacts?: number;
}

/** What one dream pass changed. */
export interface DreamResult {
  /** Clusters actually merged. */
  merged: number;
  /** Original facts removed (folded forward). */
  removed: number;
  /** Consolidated facts written. */
  added: number;
}

/**
 * One consolidation pass over the given namespaces. Lists the facts (numbered),
 * runs ONE cheap-LLM clustering call, then for each valid cluster: embeds the
 * merged text, WRITES the merged fact, and only THEN forgets its originals — so
 * a crash mid-merge leaves a harmless duplicate, never a hole. Clusters whose
 * members span more than one namespace are skipped (no project↔global leakage).
 * A no-op (empty result) when too few facts are in scope, no provider is authed,
 * or the output is unusable.
 */
export async function dreamConsolidate(
  deps: DreamDeps,
  cheapQuery: CheapQueryFn,
  namespaces: readonly string[],
  opts: DreamOptions = {},
): Promise<DreamResult> {
  const empty: DreamResult = { merged: 0, removed: 0, added: 0 };
  const now = opts.now ?? Date.now;
  const minFacts = opts.minFacts ?? DREAM_MIN_FACTS;
  const facts = namespaces.flatMap((ns) => deps.store.list(ns)).slice(0, MAX_DREAM_FACTS);
  if (facts.length < minFacts) return empty;

  // Scan before the text reaches the cheap-LLM child: a poisoned fact could
  // hijack the clustering call (prompt injection) just as it could a recall
  // injection. Reuses the recall-path scanner (T-326); a hit shows the LLM the
  // [BLOCKED] placeholder instead. Index alignment holds — sanitize preserves
  // order and length, so cluster member indices still map to `facts`.
  const listing = sanitizeForInjection(facts)
    .map((fact, i) => `${i}: ${fact.text}`)
    .join("\n");
  const raw = await cheapQuery(`Facts:\n\n${listing}`, {
    system: SYSTEM_PROMPT,
    maxChars: 4000,
  });
  if (raw === undefined) return empty;
  const clusters = parseDreamClusters(raw, facts.length);
  if (clusters.length === 0) return empty;

  let merged = 0;
  let removed = 0;
  let added = 0;
  for (const cluster of clusters) {
    const members = cluster.members
      .map((i) => facts[i])
      .filter((fact): fact is MemoryRecord => fact !== undefined);
    if (members.length < 2) continue;
    const first = members[0];
    if (first === undefined) continue;
    const namespace = first.namespace;
    // Never fold a project fact and a global fact together.
    if (!members.every((m) => m.namespace === namespace)) continue;
    const [vector] = await deps.embedder.embedDocuments([cluster.text]);
    if (vector === undefined) continue;
    // Write-forward FIRST, prune AFTER — content is never lost, even on a crash.
    deps.store.add({ id: randomUUID(), namespace, text: cluster.text, createdAt: now() }, vector);
    added += 1;
    for (const member of members) {
      if (deps.store.forget(member.id)) removed += 1;
    }
    merged += 1;
  }
  return { merged, removed, added };
}
