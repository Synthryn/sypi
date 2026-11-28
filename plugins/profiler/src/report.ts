import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Configuration } from "./config.ts";
import { flameGraph } from "./flame.ts";
import { callTree, functions, percent, type Profile } from "./model.ts";

/** What the tools return (and the panel shows): integers and text only. */
export interface Report {
  readonly type: "profile";
  readonly ok: boolean;
  readonly summary: string;
  readonly kind: string;
  readonly unit: string;
  readonly total: number;
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly file: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly tree: string;
  readonly output: string;
  readonly paths: readonly string[];
}

export const UNIT_LABEL = { us: "us", bytes: "bytes", samples: "samples" } as const;

/** A report for something that did not produce a profile: the reason is the summary. */
export function failed(why: string, kind: string, extra: Partial<Report> = {}): Report {
  return {
    type: "profile",
    ok: false,
    summary: why.slice(0, 600),
    kind,
    unit: "",
    total: 0,
    exitCode: null,
    durationMs: 0,
    file: "",
    columns: [],
    rows: [],
    tree: "",
    output: "",
    paths: [],
    ...extra,
  };
}

const clip = (value: string, limit: number) =>
  value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
/** The end of a path is the part that tells files apart. */
const clipStart = (value: string, limit: number) =>
  value.length > limit ? `…${value.slice(-(limit - 1))}` : value;

export interface Source {
  readonly kind: string;
  /** What was profiled: a command or a file name. */
  readonly title: string;
  readonly file: string;
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly output: string;
  /** Where the flame graph picture is written. */
  readonly directory: string;
}

/** The top-functions table, the call tree and the flame graph picture of a parsed profile. */
export function report(profile: Profile, source: Source, config: Configuration): Report {
  const unit = UNIT_LABEL[profile.unit];
  const rows = functions(profile)
    .slice(0, config.topFunctions)
    .map((row) => [
      clip(row.name, 120),
      String(row.self),
      String(row.total),
      percent(row.self, profile.total),
      percent(row.total, profile.total),
      clipStart(row.where, 120),
    ]);
  const hottest = rows[0];
  let png: string | undefined;
  if (config.flame) {
    const picture = flameGraph(profile, source.title, config);
    mkdirSync(source.directory, { recursive: true, mode: 0o700 });
    png = join(source.directory, "flame.png");
    writeFileSync(png, picture.png);
  }
  const tree = callTree(profile, {
    depth: config.treeDepth,
    minTenths: config.treeMinTenths,
    lines: config.treeLines,
  });
  return {
    type: "profile",
    ok: true,
    summary: `${source.kind} profile of ${clip(source.title, 80)}: ${profile.total} ${unit} in all${source.exitCode === null || source.exitCode === 0 ? "" : ` (the command exited with ${source.exitCode})`}${hottest ? `, most in ${hottest[0]} (${hottest[3]} self)` : ""}.`,
    kind: source.kind,
    unit,
    total: profile.total,
    exitCode: source.exitCode,
    durationMs: source.durationMs,
    file: source.file,
    columns: ["function", `self (${unit})`, `total (${unit})`, "self %", "total %", "where"],
    rows,
    tree: clip(tree, 6000),
    output: source.output,
    paths: png === undefined ? [] : [png],
  };
}
