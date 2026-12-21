import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import { LEVELS, levelRank, type Level } from "./cvss.ts";
import { readLockfiles, type Locked, type Pkg } from "./lockfiles.ts";
import { advisoryOf, describe, kevIds, OsvError, pool, queryBatch, type Detail } from "./osv.ts";
import type { Effect } from "./registry.ts";

export interface Finding extends Detail {
  readonly link: string;
  /** Listed by CISA as exploited in the wild (only when the kev setting is on). */
  readonly kev: boolean;
}
export interface Hit {
  readonly pkg: Pkg;
  /** Worst first. */
  readonly findings: readonly Finding[];
}
export interface Report {
  readonly files: readonly string[];
  /** Releases asked about. */
  readonly checked: number;
  /** Packages with at least one advisory, worst first. */
  readonly hits: readonly Hit[];
  readonly notes: readonly string[];
  /** More releases were locked than vulnPackages allows. */
  readonly truncated: boolean;
  readonly kev: boolean;
}

export const linkOf = (id: string) => `https://osv.dev/vulnerability/${encodeURIComponent(id)}`;
const worst = (hit: Hit) => Math.min(...hit.findings.map((finding) => levelRank(finding.level)));

/** Looks lockfile releases up on OSV; a result is kept for the session per lockfile digest and the settings that shape it. */
export class VulnLookup {
  private readonly cache = new Map<string, Promise<Report>>();

  constructor(private readonly workspace: string) {}

  lookup(
    effect: Effect,
    config: Configuration,
    force = false,
    signal?: AbortSignal,
  ): Promise<Report> {
    const locked = readLockfiles(this.workspace);
    const key = JSON.stringify([
      locked.digest,
      config.kev,
      config.vulnPackages,
      config.vulnDetails,
    ]);
    const known = this.cache.get(key);
    if (known && !force) return known;
    const report = this.build(effect, config, locked, signal);
    if (this.cache.size > 8) this.cache.clear();
    this.cache.set(key, report);
    // A failure (denied network, a cancelled call) is not remembered.
    report.catch(() => this.cache.get(key) === report && this.cache.delete(key));
    return report;
  }

  private async build(
    effect: Effect,
    config: Configuration,
    locked: Locked,
    signal?: AbortSignal,
  ): Promise<Report> {
    const notes = [...locked.problems];
    const packages = locked.packages.slice(0, config.vulnPackages);
    const base = { files: locked.files, checked: packages.length, kev: config.kev };
    const truncated = locked.packages.length > packages.length;
    if (truncated)
      notes.push(
        `${locked.packages.length} releases are locked; the first ${packages.length} were checked (vulnPackages).`,
      );
    if (packages.length === 0)
      return {
        ...base,
        hits: [],
        notes: [...notes, "No lockfile with registry releases was found."],
        truncated,
      };

    const listed = await queryBatch(effect, config, packages, signal);
    // Each advisory is read once, for the first package that has it; later packages reuse the record.
    const wanted = [...new Set(listed.flatMap((ids) => [...ids]))];
    const fetched = wanted.slice(0, config.vulnDetails);
    if (wanted.length > fetched.length)
      notes.push(
        `${wanted.length} advisories found; ${fetched.length} read in full (vulnDetails), the rest show only their id.`,
      );
    const raws = new Map<string, Record<string, unknown> | undefined>();
    let unreadable = 0;
    await pool(fetched, async (id) => {
      if (signal?.aborted) throw new OsvError("Cancelled");
      try {
        raws.set(id, await advisoryOf(effect, config, id));
      } catch (error) {
        // A denied destination stops the lookup; one bad record does not.
        if (error instanceof OsvError && error.message.startsWith("OSV is not connected"))
          throw error;
        unreadable++;
      }
    });
    if (unreadable > 0) notes.push(`${unreadable} advisories could not be read in full.`);

    let exploited = new Set<string>();
    if (config.kev)
      try {
        const feed = await kevIds(effect, config);
        exploited = feed.ids;
        if (feed.truncated)
          notes.push(
            "The CISA list was cut at the destination's response size cap: later entries are not marked.",
          );
      } catch (error) {
        notes.push(
          `Known-exploited marks skipped: ${error instanceof OsvError ? error.message : "request failed"}`,
        );
      }

    const hits: Hit[] = [];
    packages.forEach((pkg, at) => {
      const ids = [...(listed[at] ?? [])];
      if (ids.length === 0) return;
      const findings = ids.map((id): Finding => {
        const raw = raws.get(id);
        const detail: Detail = raw
          ? describe(raw, id, pkg)
          : { id, aliases: [], summary: "", level: "unknown", score: undefined, fixed: [] };
        return {
          ...detail,
          link: linkOf(id),
          kev: [detail.id, ...detail.aliases].some((name) => exploited.has(name)),
        };
      });
      findings.sort(
        (a, b) => levelRank(a.level) - levelRank(b.level) || (b.score ?? 0) - (a.score ?? 0),
      );
      hits.push({ pkg, findings });
    });
    hits.sort((a, b) => worst(a) - worst(b) || (a.pkg.name < b.pkg.name ? -1 : 1));
    return { ...base, hits, notes, truncated };
  }
}

/** The report's findings at or above `floor` (an advisory without a severity always stays). */
export function filtered(report: Report, floor: Level, text = ""): Hit[] {
  const needle = text.toLowerCase();
  return report.hits
    .filter((hit) => needle === "" || hit.pkg.name.toLowerCase().includes(needle))
    .map((hit) => ({
      pkg: hit.pkg,
      findings: hit.findings.filter(
        (finding) => finding.level === "unknown" || levelRank(finding.level) <= levelRank(floor),
      ),
    }))
    .filter((hit) => hit.findings.length > 0);
}

export const scoreText = (finding: Finding) =>
  finding.score === undefined ? finding.level : `${finding.level} ${finding.score.toFixed(1)}`;

/** The compact answer of `vulns_check`: one row per package and advisory. */
export function vulnResult(report: Report, floor: Level, limit: number, text = ""): PluginHostJson {
  const hits = filtered(report, floor, text);
  const rows = hits.flatMap((hit) =>
    hit.findings.map((finding) => [
      hit.pkg.name,
      hit.pkg.version,
      [finding.id, ...finding.aliases].join(" ").slice(0, 160),
      scoreText(finding),
      finding.fixed.join(", ").slice(0, 120),
      finding.kev ? "yes" : "",
    ]),
  );
  const shown = rows.slice(0, limit);
  const all = hits.flatMap((hit) => hit.findings);
  const counts = Object.fromEntries(
    LEVELS.map((level) => [level, all.filter((finding) => finding.level === level).length]),
  );
  return {
    type: "vulnerabilities",
    summary:
      report.files.length === 0
        ? "No supported lockfile in this workspace."
        : rows.length === 0
          ? `No known vulnerabilities in ${report.checked} locked releases (${report.files.join(", ")}).`
          : `${rows.length} advisories in ${hits.length} of ${report.checked} locked releases (${LEVELS.filter(
              (level) => counts[level],
            )
              .map((level) => `${counts[level]} ${level}`)
              .join(
                ", ",
              )})${report.kev ? `, ${rows.filter((row) => row[5] === "yes").length} known exploited` : ""}.`,
    checked: report.checked,
    count: rows.length,
    columns: ["package", "installed", "advisory", "severity", "fixed in", "exploited"],
    rows: shown,
    notes: report.notes.slice(0, 8).map((note) => note.slice(0, 300)),
    truncated: rows.length > shown.length || report.truncated,
  };
}
