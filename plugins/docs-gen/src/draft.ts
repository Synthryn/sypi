import type { Sample } from "./sample.ts";

/** The longest text `workspace.write` takes as a whole file. */
export const WRITE_LIMIT = 24 * 1024;

/** One file a command proposes to write; nothing is written until the person approves it. */
export interface Draft {
  /** The workspace-relative path shown to the person. */
  readonly label: string;
  /** The path the write names. */
  readonly path: string;
  /** SHA-256 of the file as read, null when it does not exist yet. */
  readonly digest: string | null;
  readonly before: string;
  readonly after: string;
  /** What the draft contains, one line. */
  readonly note: string;
  /** Empty when the draft can be written, else why not. */
  readonly problem: string;
}

/** Why a read file cannot be written back whole, or empty. */
export function sampleProblem(sample: Sample, after: string): string {
  if (sample.truncated)
    return `${sample.label} is larger than the bytes read (setting sampleBytes); it cannot be written.`;
  if (sample.lossy)
    return `${sample.label} is not valid UTF-8; writing it back would change other bytes.`;
  return sizeProblem(sample.label, after);
}

export function sizeProblem(label: string, after: string): string {
  return Buffer.byteLength(after) > WRITE_LIMIT
    ? `${label} would be over ${WRITE_LIMIT / 1024} KiB, the most one approved write holds.`
    : "";
}
