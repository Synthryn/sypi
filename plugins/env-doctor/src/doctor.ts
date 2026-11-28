import type { Configuration } from "./config.ts";
import { detect, probes, type Group, type Requirement } from "./detect.ts";
import { hintsFor, MANAGER_PROGRAMS, startDocker, type Hint } from "./hints.ts";
import { realSystem, type Os, type Outcome, type System } from "./system.ts";
import { parseInstalled, parseWant, satisfies, show } from "./version.ts";

export type Status = "ok" | "mismatch" | "missing";
export interface Row {
  readonly group: Group;
  readonly tool: string;
  /** What the project asks for ("any" when it only needs the program). */
  readonly wanted: string;
  /** What is installed ("-" when missing). */
  readonly installed: string;
  readonly status: Status;
  readonly source: string;
  readonly note: string;
  /** Commands that fix it; empty when ok. */
  readonly hints: readonly Hint[];
}
export interface Report {
  readonly rows: readonly Row[];
  readonly problems: number;
}

interface Probe {
  readonly outcome: Outcome;
  readonly version: string;
}

async function probe(
  system: System,
  config: Configuration,
  root: string,
  tool: string,
): Promise<Probe> {
  let last: Outcome = { missing: true, code: null, output: "", timedOut: false };
  for (const argv of probes(tool, config)) {
    last = await system.run(argv, root, config.timeoutSeconds * 1000);
    if (!last.missing) break;
  }
  const parts = last.missing ? undefined : parseInstalled(last.output, tool);
  return { outcome: last, version: parts === undefined ? "" : show(parts) };
}

const sentence = (text: string) => text.replace(/\s+/gu, " ").trim().slice(0, 160);

function evaluate(
  req: Requirement,
  found: Probe | undefined,
  daemon: Outcome | undefined,
  config: Configuration,
  platform: Os,
  managers: ReadonlySet<string>,
): Row {
  const base = { group: req.group, tool: req.tool, source: req.source };
  const wanted = req.wanted === "" ? "any" : req.wanted;
  if (req.conflict !== undefined)
    return { ...base, wanted, installed: "-", status: "mismatch", note: req.conflict, hints: [] };
  const outcome = found?.outcome;
  if (!outcome || outcome.missing)
    return {
      ...base,
      wanted,
      installed: "-",
      status: "missing",
      note: `${req.tool} is not installed or not on PATH.`,
      hints: hintsFor(req.group, req.tool, req.wanted, { managers, platform }, config),
    };
  const installed = found.version === "" ? "unknown" : found.version;
  const fix = () => hintsFor(req.group, req.tool, req.wanted, { managers, platform }, config);
  if (outcome.timedOut)
    return {
      ...base,
      wanted,
      installed,
      status: "mismatch",
      note: `${req.tool} did not answer within ${config.timeoutSeconds} s.`,
      hints: [],
    };
  if (found.version === "" && outcome.code !== 0)
    return {
      ...base,
      wanted,
      installed,
      status: "mismatch",
      note: sentence(`${req.tool} failed: ${outcome.output}`),
      hints: fix(),
    };
  if (daemon && (daemon.missing || daemon.timedOut || daemon.code !== 0))
    return {
      ...base,
      wanted,
      installed,
      status: "mismatch",
      note: `docker is installed, but its daemon does not answer: ${sentence(daemon.output) || "no reply"}`,
      hints: [startDocker(platform)],
    };
  const want = req.wanted === "" ? undefined : parseWant(req.wanted, req.dialect);
  if (want === undefined)
    return {
      ...base,
      wanted,
      installed,
      status: "ok",
      note:
        req.wanted === "" ? "" : `Cannot compare with "${req.wanted}"; the program is installed.`,
      hints: [],
    };
  const parts = parseInstalled(outcome.output, req.tool);
  if (parts === undefined)
    return {
      ...base,
      wanted,
      installed,
      status: "ok",
      note: "The installed version could not be read.",
      hints: [],
    };
  return satisfies(want, parts)
    ? { ...base, wanted, installed, status: "ok", note: "", hints: [] }
    : {
        ...base,
        wanted,
        installed,
        status: "mismatch",
        note: `Wants ${req.wanted} (${req.source}), found ${installed}.`,
        hints: fix(),
      };
}

/** Runs the checks the project asks for; a finished report is reused for `scanSeconds`. */
export class Doctor {
  private cached: { config: Configuration; at: number; report: Promise<Report> } | undefined;

  constructor(
    private readonly workspace: string,
    private readonly makeSystem: (config: Configuration) => System = realSystem,
    private readonly clock: () => number = Date.now,
  ) {}

  report(config: Configuration, force = false): Promise<Report> {
    const now = this.clock();
    const kept = this.cached;
    if (kept && !force && kept.config === config && now - kept.at < config.scanSeconds * 1000)
      return kept.report;
    const report = this.run(config);
    this.cached = { config, at: now, report };
    report.catch(() => {
      if (this.cached?.report === report) this.cached = undefined;
    });
    return report;
  }

  private async run(config: Configuration): Promise<Report> {
    const system = this.makeSystem(config);
    const reqs = detect(this.workspace, config);
    const tools = [
      ...new Set(reqs.filter((req) => req.conflict === undefined).map((req) => req.tool)),
    ];
    const found = new Map(
      await Promise.all(
        tools.map(
          async (tool) => [tool, await probe(system, config, this.workspace, tool)] as const,
        ),
      ),
    );
    const daemon =
      config.dockerDaemon && found.get("docker") && !found.get("docker")?.outcome.missing
        ? await system.run(
            ["docker", "info", "--format", "{{.ServerVersion}}"],
            this.workspace,
            config.timeoutSeconds * 1000,
          )
        : undefined;
    const platform = config.platform === "auto" ? system.platform : config.platform;
    const managers = new Set(MANAGER_PROGRAMS.filter((name) => system.has(name)));
    if (managers.has("apt-get")) managers.add("apt");
    const rows = reqs.map((req) =>
      evaluate(
        req,
        found.get(req.tool),
        req.tool === "docker" ? daemon : undefined,
        config,
        platform,
        managers,
      ),
    );
    return { rows, problems: rows.filter((row) => row.status !== "ok").length };
  }
}
