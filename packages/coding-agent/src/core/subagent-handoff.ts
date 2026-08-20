/**
 * sypi-core/subagents/handoff — typed structured child→parent handoff.
 *
 * A child's final assistant text is freeform by default. When the child emits a
 * fenced ```json block matching `HandoffV1`, the parent parses it into a machine
 * -actionable artifact so `op:status` / `op:wait` return structure the
 * orchestrator can chain on (and `branch` artifacts line up with the worktree
 * merge model). The child output is UNTRUSTED: every field is Typebox-gated with
 * length/count bounds, and any parse or validation failure falls back to the
 * existing rolling-summary behaviour (never throws).
 */
import { Type, type Static } from "typebox";

import { Check } from "typebox/value";

// Bounds keep an untrusted child from bloating the parent's context via a huge
// or deeply-nested blob. The shape is flat (no recursion), so these caps bound
// depth as well as size.
const SUMMARY_MAX = 2_000;
const ITEM_MAX = 1_000;
const LIST_MAX = 50;

const FileArtifact = Type.Object({
  type: Type.Literal("file"),
  path: Type.String({ maxLength: ITEM_MAX }),
});
const BranchArtifact = Type.Object({
  type: Type.Literal("branch"),
  name: Type.String({ maxLength: ITEM_MAX }),
});
const UrlArtifact = Type.Object({
  type: Type.Literal("url"),
  url: Type.String({ maxLength: ITEM_MAX }),
});
const NoteArtifact = Type.Object({
  type: Type.Literal("note"),
  text: Type.String({ maxLength: ITEM_MAX }),
});

const HandoffArtifactSchema = Type.Union([FileArtifact, BranchArtifact, UrlArtifact, NoteArtifact]);

export const HandoffV1Schema = Type.Object({
  version: Type.Literal(1),
  status: Type.Union([Type.Literal("done"), Type.Literal("failed"), Type.Literal("blocked")]),
  summary: Type.String({ maxLength: SUMMARY_MAX }),
  findings: Type.Array(Type.String({ maxLength: ITEM_MAX }), { maxItems: LIST_MAX }),
  nextSteps: Type.Array(Type.String({ maxLength: ITEM_MAX }), { maxItems: LIST_MAX }),
  confidence: Type.Union([Type.Literal("low"), Type.Literal("medium"), Type.Literal("high")]),
  artifacts: Type.Array(HandoffArtifactSchema, { maxItems: LIST_MAX }),
});

export type HandoffArtifact = Static<typeof HandoffArtifactSchema>;
export type HandoffV1 = Static<typeof HandoffV1Schema>;

/** Read-only handoff view accepted by presentation code and public snapshots. */
export type ReadonlyHandoffArtifact =
  | { readonly type: "file"; readonly path: string }
  | { readonly type: "branch"; readonly name: string }
  | { readonly type: "url"; readonly url: string }
  | { readonly type: "note"; readonly text: string };

export interface ReadonlyHandoffV1 {
  readonly version: 1;
  readonly status: HandoffV1["status"];
  readonly summary: string;
  readonly findings: readonly string[];
  readonly nextSteps: readonly string[];
  readonly confidence: HandoffV1["confidence"];
  readonly artifacts: readonly ReadonlyHandoffArtifact[];
}

/** The instruction appended to a child prompt so it emits a parseable handoff. */
export const HANDOFF_INSTRUCTION: string =
  "REQUIRED RESULT: do not end your run without ONE fenced ```json block matching " +
  "this exact shape (the parent PARSES it — no prose inside the block):\n" +
  '```json\n{"version":1,"status":"done|failed|blocked","summary":"one line",' +
  '"findings":["..."],"nextSteps":["..."],"confidence":"low|medium|high",' +
  '"artifacts":[{"type":"file","path":"..."},{"type":"branch","name":"..."},' +
  '{"type":"url","url":"..."},{"type":"note","text":"..."}]}\n```\n' +
  "artifacts is optional-empty ([]); use type:branch for a worktree branch the " +
  "parent should merge. Keep prose (if any) BEFORE the block. A missing or invalid " +
  "block is a failed handoff, not a successful completion.";

/** Match every fenced ```json (or bare ```) block; the LAST one wins. */
const FENCE_RE = /```(?:json)?\s*\n([\s\S]*?)\n```/g;

/**
 * Extract + validate a `HandoffV1` from a child's final assistant text. Scans
 * for the LAST fenced JSON block, parses, and Typebox-checks it. Undefined on
 * any failure — the caller keeps the existing freeform summary behaviour.
 */
export function parseHandoff(finalText: string): HandoffV1 | undefined {
  const blocks: string[] = [];
  for (const match of finalText.matchAll(FENCE_RE)) {
    const body = match[1];
    if (body !== undefined) blocks.push(body);
  }
  // Also allow a raw trailing JSON object with no fence.
  if (blocks.length === 0) {
    const trimmed = finalText.trim();
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) blocks.push(trimmed);
  }
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    const raw = blocks[index];
    if (raw === undefined) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (Check(HandoffV1Schema, parsed)) return parsed;
  }
  return undefined;
}

/** One readable line per artifact for the op:status / op:wait render. */
function artifactLine(artifact: ReadonlyHandoffArtifact): string {
  switch (artifact.type) {
    case "file":
      return `  file: ${artifact.path}`;
    case "branch":
      return `  branch: ${artifact.name}`;
    case "url":
      return `  url: ${artifact.url}`;
    case "note":
      return `  note: ${artifact.text}`;
  }
}

/**
 * Render a parsed handoff into the compact text `op:status` / `op:wait` serve.
 * `mergeTarget` (the child's worktree branch, when isolated) is appended to a
 * `branch` artifact so the orchestrator knows what to merge.
 */
export function renderHandoff(handoff: ReadonlyHandoffV1, mergeTarget?: string): string {
  const lines = [`status: ${handoff.status} (confidence: ${handoff.confidence})`, handoff.summary];
  if (handoff.findings.length > 0) {
    lines.push("findings:", ...handoff.findings.map((f) => `  - ${f}`));
  }
  if (handoff.nextSteps.length > 0) {
    lines.push("next steps:", ...handoff.nextSteps.map((s) => `  - ${s}`));
  }
  if (handoff.artifacts.length > 0) {
    lines.push("artifacts:", ...handoff.artifacts.map(artifactLine));
    if (mergeTarget !== undefined && handoff.artifacts.some((a) => a.type === "branch")) {
      lines.push(`  (merge target: ${mergeTarget})`);
    }
  }
  return lines.join("\n");
}
