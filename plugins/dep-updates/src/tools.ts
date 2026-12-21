import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import { severityRank } from "./audit.ts";
import { ECOSYSTEMS, JUMPS, type Configuration, type Ecosystem, type Jump } from "./config.ts";
import { linkOf } from "./links.ts";
import { Refusal, type Job } from "./jobs.ts";
import type { Advisory, Outdated } from "./parse.ts";
import type { Scan } from "./scan.ts";
import { RANK } from "./semver.ts";

export type Args = { readonly [key: string]: PluginHostJson };

/** A tool call's arguments checked against what its schema allows. */
export function argumentsOf(input: PluginHostJson, allowed: readonly string[]): Args {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Refusal("Invalid input");
  if (Object.keys(input).some((key) => !allowed.includes(key))) throw new Refusal("Invalid input");
  // Checked above to be a plain object; `Array.isArray` does not narrow a readonly array away.
  return input as Args;
}

const text = (args: Args, key: string, max: number): string => {
  const value = args[key];
  if (value === undefined) return "";
  if (typeof value !== "string" || value.length > max || value.includes("\0"))
    throw new Refusal(`Invalid ${key}`);
  return value;
};
const flag = (args: Args, key: string): boolean => {
  const value = args[key];
  if (value !== undefined && typeof value !== "boolean")
    throw new Refusal(`${key} must be true or false`);
  return value === true;
};
const oneOf = <T extends string>(args: Args, key: string, allowed: readonly T[]): T | "" => {
  const value = text(args, key, 32);
  if (value !== "" && !(allowed as readonly string[]).includes(value))
    throw new Refusal(`${key} must be one of ${allowed.join(", ")}`);
  return value as T | "";
};

export interface Query {
  readonly ecosystem: Ecosystem | "";
  readonly text: string;
  /** The smallest jump shown. */
  readonly jump: Jump;
  readonly security: boolean;
}

export const parse = {
  outdated: (args: Args, config: Configuration) => ({
    query: {
      ecosystem: oneOf(args, "ecosystem", ECOSYSTEMS),
      text: text(args, "filter", 120),
      jump: oneOf(args, "jump", JUMPS) || config.minJump,
      security: flag(args, "security"),
    } satisfies Query,
    refresh: flag(args, "refresh"),
    limit: (() => {
      const given = args["limit"];
      if (given === undefined) return config.toolRows;
      if (typeof given !== "number" || !Number.isInteger(given) || given < 1 || given > 200)
        throw new Refusal("limit must be a whole number from 1 to 200");
      return Math.min(given, config.toolRows);
    })(),
  }),
  upgrade: (args: Args) => {
    const name = text(args, "package", 200);
    if (name === "") throw new Refusal("Invalid package");
    return { name, to: text(args, "to", 64) };
  },
};

export const idOf = (item: Pick<Outdated, "ecosystem" | "name">): string =>
  `${item.ecosystem}:${item.name}`;

/** The outdated packages a query keeps, in scan order (worst first within an ecosystem). */
export function select(scan: Scan, query: Query, config: Configuration): Outdated[] {
  const floor = Math.max(RANK[config.minJump], RANK[query.jump]);
  const needle = query.text.toLowerCase();
  return scan.ecosystems
    .filter((one) => query.ecosystem === "" || one.id === query.ecosystem)
    .flatMap((one) => one.items)
    .filter(
      (item) =>
        RANK[item.jump] >= floor &&
        (!query.security || item.advisories.length > 0) &&
        (needle === "" || item.name.toLowerCase().includes(needle)),
    );
}

export interface Unlisted {
  readonly ecosystem: Ecosystem;
  readonly name: string;
  readonly advisories: readonly Advisory[];
}

/** Packages the audit flags that are not behind (so no upgrade is listed for them). */
export function unlisted(scan: Scan, query: Query): Unlisted[] {
  const needle = query.text.toLowerCase();
  return scan.ecosystems
    .filter((one) => query.ecosystem === "" || one.id === query.ecosystem)
    .flatMap((one) =>
      [...one.advisories]
        .filter(
          ([name]) =>
            !one.items.some((item) => item.name === name) &&
            (needle === "" || name.toLowerCase().includes(needle)),
        )
        .map(([name, advisories]) => ({ ecosystem: one.id, name, advisories })),
    )
    .toSorted(
      (a, b) =>
        severityRank(worst(a.advisories)) - severityRank(worst(b.advisories)) ||
        (a.name < b.name ? -1 : 1),
    );
}

export const worst = (list: readonly Advisory[]): string =>
  list.toSorted((a, b) => severityRank(a.severity) - severityRank(b.severity))[0]?.severity ?? "";

/** `high: title`, the first advisory with how many more there are. */
export const advisoryText = (list: readonly Advisory[]): string => {
  const first = list.toSorted((a, b) => severityRank(a.severity) - severityRank(b.severity))[0];
  return first === undefined
    ? ""
    : `${first.severity}: ${first.title}${list.length > 1 ? ` (+${list.length - 1} more)` : ""}`;
};

export const countOf = (items: readonly Outdated[]): Record<Jump, number> => ({
  major: items.filter((item) => item.jump === "major").length,
  minor: items.filter((item) => item.jump === "minor").length,
  patch: items.filter((item) => item.jump === "patch").length,
});

/** The scan as the table card reads it: one row per outdated package, then the audit-only findings. */
export function listResult(
  scan: Scan,
  query: Query,
  config: Configuration,
  workspace: string,
  limit: number,
): PluginHostJson {
  const items = select(scan, query, config);
  const flagged = query.security || items.length === 0 ? unlisted(scan, query) : [];
  const rows = [
    ...items.map((item) => [
      idOf(item).slice(0, 120),
      item.current,
      item.wanted,
      item.latest,
      item.jump,
      advisoryText(item.advisories).slice(0, 160),
      config.showLinks ? linkOf(item, workspace).slice(0, 200) : "",
    ]),
    ...flagged.map((item) => [
      idOf(item).slice(0, 120),
      "",
      "",
      "",
      "",
      advisoryText(item.advisories).slice(0, 160),
      "",
    ]),
  ];
  const shown = rows.slice(0, limit);
  const counts = countOf(items);
  const checked = scan.ecosystems.filter((one) => one.status === "ok").map((one) => one.id);
  const notes = scan.ecosystems
    .filter((one) => one.note !== "")
    .map((one) => `${one.id}: ${one.note}`);
  return {
    type: "dependencies",
    summary:
      scan.ecosystems.length === 0
        ? "No package.json, Cargo.toml, Python project files or go.mod in this workspace."
        : rows.length === 0
          ? `Nothing outdated${checked.length > 0 ? ` in ${checked.join(", ")}` : ""}.`
          : `${items.length} outdated (${counts.major} major, ${counts.minor} minor, ${counts.patch} patch), ${
              items.filter((item) => item.advisories.length > 0).length + flagged.length
            } with security advisories. Upgrade one with deps.upgrade using its package id.`,
    count: rows.length,
    columns: ["package", "current", "wanted", "latest", "jump", "security", "changelog"],
    rows: shown,
    notes: notes.slice(0, 8).map((note) => note.slice(0, 300)),
    truncated: rows.length > shown.length,
  };
}

/** The package a call names: `ecosystem:name`, or a bare name only one ecosystem has. */
export function resolve(scan: Scan, ref: string): Outdated | undefined {
  const all = scan.ecosystems.flatMap((one) => one.items);
  const exact = all.find((item) => idOf(item) === ref);
  if (exact) return exact;
  const named = all.filter((item) => item.name === ref);
  if (named.length > 1)
    throw new Refusal(
      `Several ecosystems have "${ref}": ${named.map(idOf).join(", ")}. Use one of these ids.`,
    );
  return named[0];
}

/** How long a run took, as people say it: 0.4 s, 12 s, 3 min 5 s. */
export function span(ms: number): string {
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)} s`;
  const seconds = Math.round(ms / 1000);
  return seconds < 120 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** The upgrade-result card: one job's state and the end of its output. */
export function jobResult(job: Job, item: Outdated, version: string, now: number): PluginHostJson {
  const duration = Math.min((job.endedAt ?? now) - job.startedAt, 86_400_000);
  const how =
    job.status === "running"
      ? "is still running in the background"
      : job.status === "exited" && job.exitCode === 0
        ? "succeeded"
        : job.status === "exited"
          ? `failed (exit ${job.exitCode})`
          : job.status === "timed_out"
            ? "timed out"
            : job.status === "stopped"
              ? "was stopped"
              : "could not start";
  return {
    job: job.id,
    package: job.target,
    command: job.command.slice(0, 1024),
    status: job.status,
    exitCode: job.exitCode,
    signal: job.signal,
    output: job.output,
    truncated: job.truncated,
    timedOut: job.status === "timed_out",
    durationMs: duration,
    refused: false,
    text: `Upgrade of ${job.target} from ${item.current} to ${version} ${how} (${job.command}, ${span(duration)}).${
      job.output.trim() === "" ? "" : `\n\n${job.output.trim().slice(-2000)}`
    }`,
  };
}

/**
 * What the model sees when a call is refused before anything ran. A failed invocation is shown to it only as
 * "denied by policy", so the reason travels in an ordinary result instead.
 */
export function refused(reason: string): PluginHostJson {
  return {
    job: "",
    package: "",
    command: "",
    status: "refused",
    exitCode: null,
    signal: null,
    output: "",
    truncated: false,
    timedOut: false,
    durationMs: 0,
    refused: true,
    text: reason,
  };
}
