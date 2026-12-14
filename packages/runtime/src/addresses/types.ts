import type { MetaAddress, MetaRange } from "../../../protocol/src/meta-address.ts";
import type { SettingCatalogEntry } from "../../../protocol/src/setting-protection.ts";
import type { RuleFiles } from "../context/rule-files.ts";
import type { ProfileAdmissionSnapshot } from "../profiles/drafts/types.ts";
import type { ExecutionIdentity } from "../../../protocol/src/handshake-contract.ts";
import type { AuthoritySnapshot } from "../permissions/grants.ts";
import type { GrantEnforcement } from "../service/grants.ts";
import type { JournalScope } from "../storage/journal.ts";
import type { SessionSearchLimits } from "../storage/session-search.ts";
import type { SkillFiles } from "./skill-files.ts";

/** A refusal or a miss the model should read as text; never a crash. */
export class AddressError extends Error {}

export interface AddressEntry {
  /** What follows `@kind/`. */
  readonly path: string;
  readonly detail: string;
}

export interface SettingEntry {
  readonly key: string;
  readonly value: string;
  /** Where the value comes from (a profile revision, the client's settings...). */
  readonly source: string;
  /** What the client says of this setting; absent for a profile's values, which an agent never changes. */
  readonly catalog?: SettingCatalogEntry;
}

/** The part of a run that decides which kinds it can use; the instruction preview builds it without admitting work. */
export type AddressAvailability = Pick<
  AddressRun,
  | "profileId"
  | "writes"
  | "settingsWrites"
  | "workspaceReadable"
  | "skills"
  | "parentRunId"
  | "attended"
  | "writeTool"
  | "workspaceIdentity"
>;

/** What a run needs to ask for the person's consent to read an MCP resource; fixed when the run is admitted. */
export interface AddressConsent {
  readonly execution: ExecutionIdentity;
  readonly authority: AuthoritySnapshot;
  readonly grants: GrantEnforcement;
}

/**
 * What the admitted run lets an address see. Built once when the run is admitted, so a setting
 * changed afterwards (the model-writes switch included) never reaches work already admitted.
 */
export interface AddressRun {
  readonly sessionKey: string;
  readonly sessionId: string;
  readonly runId: string;
  /** The parent run when this run is a subagent; its inbox is read through `@agents/inbox`. */
  readonly parentRunId?: string;
  readonly profileId: string;
  /** The folder the run was admitted in; absent for a run admitted before folders were recorded. */
  readonly workspaceIdentity?: string;
  /** What a package kind needs to be called under this run's identity and configuration. */
  readonly scope: JournalScope;
  readonly profile: ProfileAdmissionSnapshot;
  readonly configRevision: string;
  /** The user's `meta addresses: model writes` setting as admitted. */
  readonly writes: boolean;
  /** The user's `settings changes` setting as admitted: the model may propose settings changes, each one approved by the user. */
  readonly settingsWrites?: boolean;
  /** The `addresses.sessionSearch*` settings as admitted; absent means the defaults. */
  readonly sessionSearch?: SessionSearchLimits;
  readonly workspaceRoot: string;
  /** The run's tools include `write`; absent where that is not known yet (the instruction preview). */
  readonly writeTool?: boolean;
  /** A read grant covers the whole workspace, so the repository may be shown. */
  readonly workspaceReadable: boolean;
  readonly settings: readonly SettingEntry[];
  readonly skills: readonly { readonly id: string; readonly text: string }[];
  readonly rules: () => Promise<RuleFiles | undefined>;
  /** Saved results of this run's tool calls by call id. */
  readonly outputs: {
    list(): Promise<readonly AddressEntry[]>;
    read(callId: string): Promise<string | undefined>;
    /** The run's saved results in order, as `@out/<n>.log`; absent where nothing is saved. */
    logs?(): Promise<readonly { readonly n: number; readonly callId: string }[]>;
    log?(n: number): Promise<string | undefined>;
  };
  /** The files of the selected skills; absent when no skill has a granted folder. */
  readonly skillFiles?: SkillFiles | undefined;
  readonly signal?: AbortSignal | undefined;
  /** The person is reading this run live: not a subagent, not a pre-approved unattended run. */
  readonly attended?: boolean;
  /** Present when the run can ask for consent through the grant service. */
  readonly consent?: AddressConsent;
}

/**
 * The lines of `text` a selector picks (1-based, inclusive; `N-` runs to the end, `-N` is the last N
 * and simply the whole text when it is shorter). Overlapping or touching parts merge and come out in
 * text order; a gap between parts is marked unless `:raw` asks for the verbatim lines. A part that
 * starts past the end is an error naming the line count; one that merely ends past it is clamped.
 */
export function lineRange(text: string, range: MetaRange | undefined): string {
  if (range === undefined || range.parts.length === 0) return text;
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const total = lines.length;
  const spans: { from: number; to: number }[] = [];
  for (const part of range.parts) {
    if ("tail" in part) spans.push({ from: Math.max(1, total - part.tail + 1), to: total });
    else if (part.from > total)
      throw new AddressError(`line ${part.from} is past the end: the text has ${total} lines`);
    else spans.push({ from: part.from, to: Math.min(part.to ?? total, total) });
  }
  const merged: { from: number; to: number }[] = [];
  for (const span of spans
    .filter(({ from, to }) => from <= to)
    .toSorted((a, b) => a.from - b.from)) {
    const last = merged.at(-1);
    if (last !== undefined && span.from <= last.to + 1) last.to = Math.max(last.to, span.to);
    else merged.push({ ...span });
  }
  const out: string[] = [];
  for (const [index, { from, to }] of merged.entries()) {
    const before = merged[index - 1];
    if (before !== undefined && range.raw !== true) {
      const skipped = from - before.to - 1;
      out.push(`[… ${skipped} line${skipped === 1 ? "" : "s"} skipped]`);
    }
    out.push(...lines.slice(from - 1, to));
  }
  return out.join("\n");
}

/** Rows as aligned `name  detail` lines, the form every listing uses. */
export function listing(kind: string, entries: readonly AddressEntry[]): string {
  if (entries.length === 0) return `@${kind}: nothing to list`;
  const width = Math.min(48, Math.max(...entries.map((entry) => entry.path.length)));
  return entries
    .map((entry) => `@${kind}/${entry.path.padEnd(width)}  ${entry.detail}`.trimEnd())
    .join("\n");
}

/** The integer behind a query selector, or the default; an unusable value is an error naming the selector. */
export function intQuery(
  address: Pick<MetaAddress, "query">,
  key: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = address.query[key];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max)
    throw new AddressError(`${key} must be a whole number from ${min} to ${max}`);
  return value;
}

/** The first `bytes` of `text` cut on a character boundary, with a note when it was cut. */
export function clipText(text: string, bytes: number): string {
  if (Buffer.byteLength(text) <= bytes) return text;
  let cut = Buffer.from(text).subarray(0, bytes).toString("utf8");
  if (cut.endsWith("\uFFFD")) cut = cut.slice(0, -1);
  return `${cut}\n[cut at ${bytes} bytes; narrow it with :from-to or a query]`;
}
