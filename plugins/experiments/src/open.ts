import type { PluginHostJson } from "sypi/sdk/host";
import { argumentsOf, parse } from "./args.ts";
import type { Configuration } from "./config.ts";
import { Refusal, Repo } from "./git.ts";
import { facts, standingLine } from "./report.ts";
import type { Session, Store } from "./store.ts";

const slug = (name: string) =>
  name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-|-$/gu, "")
    .slice(0, 40) || "session";

async function clean(repo: Repo, config: Configuration): Promise<boolean> {
  if (config.allowDirty) return true;
  return (await repo.changes()).every((change) => change.kind === "untracked");
}

async function branchFor(repo: Repo, config: Configuration, name: string): Promise<string> {
  const here = await repo.branch();
  if (!config.createBranch || here.startsWith(config.branchPrefix)) return here;
  const base = `${config.branchPrefix}${slug(name)}`;
  for (let attempt = 1; attempt < 20; attempt++) {
    const candidate = attempt === 1 ? base : `${base}-${attempt}`;
    try {
      await repo.git(["switch", "-q", "-c", candidate]);
      return candidate;
    } catch {
      // The name is taken; try the next one.
    }
  }
  throw new Refusal(`Could not create a branch named ${base}.`);
}

/** Opens, reconfigures or restarts the workspace's session. */
export async function openSession(
  input: PluginHostJson,
  config: Configuration,
  workspace: string,
  store: Store,
): Promise<PluginHostJson> {
  const args = argumentsOf(input, [
    "name",
    "command",
    "metric",
    "unit",
    "direction",
    "goal",
    "scopePaths",
    "offLimits",
    "maxRuns",
    "newSegment",
  ]);
  const name = parse.required(args, "name", 80);
  const repo = await Repo.open(workspace, config);
  const existing = store.get();
  const same = existing?.name.toLowerCase() === name.toLowerCase();
  const command = parse.optional(args, "command", 512);
  const direction = parse.direction(args);
  const metric = parse.optional(args, "metric", 64);
  const unit = parse.optional(args, "unit", 16);
  const goal = parse.optional(args, "goal", 400);
  const scopePaths =
    args["scopePaths"] === undefined ? undefined : parse.list(args, "scopePaths", 32, 200);
  const offLimits =
    args["offLimits"] === undefined ? undefined : parse.list(args, "offLimits", 32, 200);
  const maxRuns = parse.whole(args, "maxRuns", 0, 1000);
  const segment = parse.flag(args, "newSegment");
  if (metric !== undefined && !/^[\w./-]+$/u.test(metric))
    throw new Refusal("metric is a word such as latency_ms (letters, digits, . _ / -)");

  if (existing && same && !segment) {
    const changesBenchmark =
      (command !== undefined && command !== existing.command) ||
      (metric !== undefined && metric !== existing.metric) ||
      (direction !== undefined && direction !== existing.direction);
    if (changesBenchmark)
      throw new Refusal(
        "The benchmark command, metric and direction are fixed within a segment. Pass newSegment: true to start a fresh baseline with new ones.",
      );
    Object.assign(existing, {
      goal: goal ?? existing.goal,
      unit: unit ?? existing.unit,
      scopePaths: scopePaths ?? existing.scopePaths,
      offLimits: offLimits ?? existing.offLimits,
      maxRuns: maxRuns ?? existing.maxRuns,
      active: true,
    });
    store.save(existing);
    return {
      refused: false,
      message: `Reconfigured ${existing.name}. ${standingLine(existing)}.`,
      ...facts(existing),
    };
  }

  if (command === undefined || command === "")
    throw new Refusal(
      "command is required: the benchmark, run through the shell, that prints METRIC name=value lines.",
    );
  if (!(await clean(repo, config)) && !(existing && same))
    throw new Refusal(
      "The working tree has uncommitted changes to tracked files. Commit or stash them first (a discarded run would otherwise revert them), or turn on allowDirty in the package settings.",
    );
  const head = await repo.head();
  if (existing && same && segment) {
    Object.assign(existing, {
      command,
      metric: metric ?? existing.metric,
      unit: unit ?? existing.unit,
      direction: direction ?? existing.direction,
      goal: goal ?? existing.goal,
      scopePaths: scopePaths ?? existing.scopePaths,
      offLimits: offLimits ?? existing.offLimits,
      maxRuns: maxRuns ?? existing.maxRuns,
      segment: existing.segment + 1,
      baselineCommit: head,
      active: true,
      pending: null,
    });
    store.save(existing);
    return {
      refused: false,
      message: `Segment ${existing.segment} started: run the benchmark to set its baseline.`,
      ...facts(existing),
    };
  }

  const branch = await branchFor(repo, config, name);
  const session: Session = {
    name,
    goal: goal ?? "",
    command,
    metric: metric ?? "metric",
    unit: unit ?? "",
    direction: direction ?? "lower",
    scopePaths: scopePaths ?? [],
    offLimits: offLimits ?? [],
    maxRuns: maxRuns ?? 0,
    branch,
    baselineCommit: head,
    segment: 1,
    active: true,
    protectedFiles: await repo.untracked(),
    notes: "",
    ideas: [],
    runs: [],
    pending: null,
    serial: 0,
  };
  store.save(session);
  const replaced = existing
    ? ` It replaced "${existing.name}" (${existing.runs.length} runs).`
    : "";
  return {
    refused: false,
    message: `Session "${name}" is ready on ${branch}.${replaced} Run the benchmark to set the baseline, then log it as keep.`,
    ...facts(session),
  };
}
