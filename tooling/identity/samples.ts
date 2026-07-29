/**
 * Recorded observations of what the real first-party clients send, checked into
 * the repository rather than left in per-machine state: they are the project's
 * record, a fresh checkout must be able to compare against them, and changing
 * one is a reviewed edit rather than a local side effect.
 *
 * An entry is a claim about someone else's software. `observedFrom` says where
 * the claim came from and `verified` says whether anyone actually saw it, so a
 * value carried from prior art can be present without being believed.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RecordedSample } from "./check.ts";
import { REPO_ROOT } from "./root.ts";

export type SampleStore = Readonly<Record<string, RecordedSample>>;

export function samplesPath(): string {
  return join(REPO_ROOT, "tooling", "identity", "samples.json");
}

/** Identity + field, the key a recorded observation is filed under. */
export function sampleKey(identity: string, field: string): string {
  return `${identity}/${field}`;
}

function asSample(value: unknown): RecordedSample | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const observed = record["value"];
  const from = record["observedFrom"];
  const at = record["observedAt"];
  const verified = record["verified"];
  if (typeof observed !== "string" || typeof from !== "string" || typeof at !== "string") {
    return undefined;
  }
  return { value: observed, observedFrom: from, observedAt: at, verified: verified === true };
}

/** Parse a store, skipping malformed entries rather than failing the run. */
export function parseSamples(text: string): SampleStore {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  const out: Record<string, RecordedSample> = {};
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    const sample = asSample(value);
    if (sample !== undefined) out[key] = sample;
  }
  return out;
}

export function readSamples(path: string = samplesPath()): SampleStore {
  if (!existsSync(path)) return {};
  try {
    return parseSamples(readFileSync(path, "utf8"));
  } catch {
    return {};
  }
}

/** Upsert one observation, keys sorted so a recorded edit reviews cleanly. */
export function writeSample(
  key: string,
  sample: RecordedSample,
  path: string = samplesPath(),
): SampleStore {
  const merged: Record<string, RecordedSample> = { ...readSamples(path), [key]: sample };
  const sorted: Record<string, RecordedSample> = {};
  for (const name of Object.keys(merged).toSorted()) {
    const value = merged[name];
    if (value !== undefined) sorted[name] = value;
  }
  writeFileSync(path, `${JSON.stringify(sorted, null, 2)}\n`, "utf8");
  return sorted;
}
