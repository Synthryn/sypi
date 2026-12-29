import { type PluginHostJson, clip, plural } from "@synthryn/sypi/sdk/host";
import { display, Refusal } from "./cli.ts";
import type { Configuration } from "./config.ts";
import { maskLines, review, reviewText, total, type Review } from "./review.ts";
import { blank, failure, table, type Result } from "./result.ts";
import { isDigest } from "./store.ts";
import {
  address,
  argumentsOf,
  flag,
  run,
  targetOf,
  where,
  type Ctx,
  type Target,
  assertProvidersUntracked,
} from "./target.ts";

export type Tool = (input: PluginHostJson, ctx: Ctx) => Promise<Result>;

const counts = (found: Review) => ({
  create: found.counts.create,
  update: found.counts.update,
  delete: found.counts.delete,
  replace: found.counts.replace,
});

/** "2 to add, 1 to change" for the kinds that have changes. */
function describeCounts(found: Pick<Review, "counts">, config: Configuration): string {
  const parts = (["create", "update", "delete", "replace"] as const)
    .filter((kind) => found.counts[kind] > 0)
    .map((kind) => `${found.counts[kind]} ${config.actionLabels[kind]}`);
  return parts.length === 0 ? "no changes" : parts.join(", ");
}

/** The plan as a table: one row per resource that changes. */
export function planRows(found: Review, config: Configuration): string[][] {
  return found.changes.map((change) => [
    config.actionLabels[change.action],
    change.address,
    change.reason === ""
      ? plural(change.attributes.length, "attribute")
      : `${plural(change.attributes.length, "attribute")} · ${change.reason}`,
  ]);
}

export const PLAN_COLUMNS = ["change", "resource", "detail"];

/**
 * `plan -out` into the package's folder, read back as a review, saved under a digest. A teardown is
 * its own tool, so no argument of `tf.plan` can turn it into one.
 */
const planner =
  (destroy: boolean): Tool =>
  async (input, ctx) => {
    const args = argumentsOf(input, ["dir", "workspace", "refresh"]);
    const target = targetOf(ctx, args);
    await assertProvidersUntracked(target.cwd);
    const { config } = ctx;
    const scratch = ctx.plans.scratch();
    const argv = [
      "plan",
      "-input=false",
      "-no-color",
      "-detailed-exitcode",
      `-lock-timeout=${config.lockTimeoutSeconds}s`,
      `-out=${scratch}`,
      ...(destroy ? ["-destroy"] : []),
      ...(flag(args, "refresh") === false ? ["-refresh=false"] : []),
    ];
    const shown = display([
      target.program.file,
      ...argv.filter((part) => !part.startsWith("-out=")),
    ]);
    const planned = await run(ctx, target, argv, config.planTimeoutSeconds);
    const base = { ...where(target), command: shown };
    if (planned.code === 0)
      return blank({
        ...base,
        type: "plan",
        summary: "No changes: the infrastructure matches the configuration.",
      });
    if (planned.code !== 2 || planned.timedOut || planned.aborted)
      return failure(shown, planned, base);
    const read = await readPlan(ctx, target, scratch, base, shown);
    if ("failed" in read) return read.failed;
    const found = read.review;
    const saved = ctx.plans.save(
      scratch,
      {
        dir: target.dir,
        workspace: target.workspace,
        tool: target.program.name,
        counts: found.counts,
      },
      config.keepPlans,
    );
    ctx.remember(found, saved.digest, target.dir, target.workspace);
    return planResult(found, saved.digest, 1, config, { ...base, command: shown });
  };
/** tf.plan */
export const plan = planner(false);
/** tf.plan.destroy */
export const planDestroy = planner(true);

/** The saved plan file read back with `show -json`; a plan too large to read whole is not guessed at. */
async function readPlan(
  ctx: Ctx,
  target: Target,
  file: string,
  base: Partial<Result>,
  shown: string,
): Promise<{ review: Review } | { failed: Result }> {
  const json = await run(
    ctx,
    target,
    ["show", "-json", "-no-color", file],
    ctx.config.readTimeoutSeconds,
    { json: true },
  );
  const reading = `${shown} (reading the plan)`;
  if (json.code !== 0 || json.timedOut || json.aborted)
    return { failed: failure(reading, json, base) };
  if (json.truncated)
    return {
      failed: failure(
        reading,
        { ...json, stderr: "The plan is larger than 32 MB of JSON and was not read." },
        base,
      ),
    };
  try {
    return { review: review(json.stdout, ctx.config) };
  } catch {
    return { failed: failure(reading, { ...json, stderr: "The plan was not valid JSON." }, base) };
  }
}

/** One page of a plan as a result: the counts of the whole plan, the rows and text of the page. */
function planResult(
  found: Review,
  digest: string,
  page: number,
  config: Configuration,
  base: Partial<Result>,
): Result {
  const pages = Math.max(1, Math.ceil(found.changes.length / config.pageRows));
  const at = Math.min(Math.max(1, page), pages);
  const here = {
    ...found,
    changes: found.changes.slice((at - 1) * config.pageRows, at * config.pageRows),
  };
  const grid = table(PLAN_COLUMNS, planRows(here, config), config.rows);
  return blank({
    ...base,
    ...counts(found),
    type: "plan",
    digest,
    columns: grid.columns,
    rows: grid.rows,
    truncated: grid.cut,
    summary: `${plural(total(found.counts), "resource")} change: ${describeCounts(found, config)}. Saved as ${digest}; tf.apply takes this digest after review.${pages > 1 ? ` Page ${at} of ${pages}: tf.plan.summary with this digest and page lists the rest.` : ""}`,
    text: clip(reviewText(here, config), 60000),
  });
}

/** tf.plan.summary: a page of a saved plan. It only reads the saved file; nothing runs against the infrastructure. */
export const planSummary: Tool = async (input, ctx) => {
  const args = argumentsOf(input, ["digest", "page"]);
  const { config } = ctx;
  const digest = args["digest"];
  if (!isDigest(digest)) throw new Refusal("digest is the 32 characters tf.plan returned");
  const page = args["page"] === undefined ? 1 : Number(args["page"]);
  if (!Number.isSafeInteger(page) || page < 1) throw new Refusal("page is a whole number from 1");
  const saved = ctx.plans.load(digest, config.planMaxAgeMinutes * 60_000);
  const target = targetOf(ctx, { dir: saved.dir, workspace: saved.workspace });
  // `show -json` starts the providers, which may have been committed since the plan was made.
  await assertProvidersUntracked(target.cwd);
  const base = where(target);
  const read = await readPlan(ctx, target, ctx.plans.file(digest), base, "show");
  if ("failed" in read) return read.failed;
  return planResult(read.review, digest, page, config, {
    ...base,
    command: "show -json (saved plan)",
  });
};

interface ValidateReport {
  valid?: boolean | undefined;
  error_count?: number | undefined;
  warning_count?: number | undefined;
  diagnostics?:
    | {
        severity?: string | undefined;
        summary?: string | undefined;
        detail?: string | undefined;
        range?: { filename?: string | undefined; start?: { line?: number | undefined } };
      }[]
    | undefined;
}

const member = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, key) : undefined;
const textOf = (value: unknown, key: string) => {
  const field = member(value, key);
  return typeof field === "string" ? field : undefined;
};
const numberOf = (value: unknown, key: string) => {
  const field = member(value, key);
  return typeof field === "number" ? field : undefined;
};
/** `validate -json` with every field checked; output that is not an object throws. */
function parseValidate(stdout: string): ValidateReport {
  const parsed: unknown = JSON.parse(stdout);
  if (typeof parsed !== "object" || parsed === null) throw new Error("Not a report");
  const valid = member(parsed, "valid");
  const found = member(parsed, "diagnostics");
  return {
    valid: typeof valid === "boolean" ? valid : undefined,
    error_count: numberOf(parsed, "error_count"),
    warning_count: numberOf(parsed, "warning_count"),
    diagnostics: Array.isArray(found)
      ? found.map((item: unknown) => {
          const range = member(item, "range");
          const line = numberOf(member(range, "start"), "line");
          return {
            severity: textOf(item, "severity"),
            summary: textOf(item, "summary"),
            detail: textOf(item, "detail"),
            range: { filename: textOf(range, "filename"), start: { line } },
          };
        })
      : undefined,
  };
}

export const validate: Tool = async (input, ctx) => {
  const target = targetOf(ctx, argumentsOf(input, ["dir"]));
  await assertProvidersUntracked(target.cwd);
  const argv = ["validate", "-json", "-no-color"];
  const command = display([target.program.file, ...argv]);
  const outcome = await run(ctx, target, argv, ctx.config.readTimeoutSeconds);
  const base = { ...where(target), command };
  if (outcome.timedOut || outcome.aborted) return failure(command, outcome, base);
  let report: ValidateReport;
  try {
    report = parseValidate(outcome.stdout);
  } catch {
    return failure(command, outcome, base);
  }
  const found = report.diagnostics ?? [];
  const grid = table(
    ["severity", "summary", "where"],
    found.map((item) => [
      item.severity ?? "",
      item.summary ?? "",
      item.range?.filename === undefined
        ? ""
        : `${item.range.filename}${item.range.start?.line === undefined ? "" : `:${item.range.start.line}`}`,
    ]),
    ctx.config.rows,
  );
  return blank({
    ...base,
    type: "validate",
    exitCode: outcome.code,
    columns: grid.columns,
    rows: grid.rows,
    truncated: grid.cut,
    summary: report.valid
      ? found.length === 0
        ? "The configuration is valid."
        : `The configuration is valid, with ${plural(report.warning_count ?? found.length, "warning")}.`
      : `Invalid: ${plural(report.error_count ?? found.length, "error")}.`,
    text: found
      .filter((item) => item.detail)
      .map((item) => `${item.severity ?? ""}: ${item.summary ?? ""}\n${item.detail ?? ""}`)
      .join("\n\n"),
  });
};

/** tf.fmt: `fmt -check`; changes no file. */
export const fmt: Tool = async (input, ctx) => {
  const args = argumentsOf(input, ["dir", "recursive"]);
  const target = targetOf(ctx, args);
  const { config } = ctx;
  const tail = flag(args, "recursive") === false ? [] : ["-recursive"];
  const argv = ["fmt", "-check", "-list=true", "-no-color", ...tail];
  const command = display([target.program.file, ...argv]);
  const listed = await run(ctx, target, argv, config.readTimeoutSeconds);
  const base = { ...where(target), command };
  if ((listed.code !== 0 && listed.code !== 3) || listed.timedOut || listed.aborted)
    return failure(command, listed, base);
  const files = listed.stdout.split("\n").filter((line) => line.trim() !== "");
  let diff = "";
  if (files.length > 0 && config.fmtDiff) {
    const shown = await run(
      ctx,
      target,
      ["fmt", "-check", "-diff", "-list=false", "-no-color", ...tail],
      config.readTimeoutSeconds,
    );
    diff = shown.stdout;
  }
  const grid = table(
    ["file"],
    files.map((file) => [file]),
    config.rows,
  );
  return blank({
    ...base,
    type: "fmt",
    exitCode: listed.code,
    columns: grid.columns,
    rows: grid.rows,
    truncated: grid.cut,
    summary:
      files.length === 0
        ? "Every file is formatted."
        : `${plural(files.length, "file")} would be reformatted (nothing was changed).`,
    text: diff,
  });
};

const ADDRESS_PARTS = /(?:^|\.)(data\.)?([a-z][a-z0-9_]*)\.[^.[\]]+(?:\[.*\])?$/u;

export const stateList: Tool = async (input, ctx) => {
  const args = argumentsOf(input, ["dir", "workspace", "filter"]);
  const target = targetOf(ctx, args);
  const filter = address(args, "filter");
  const argv = ["state", "list", ...(filter === undefined ? [] : [filter])];
  const command = display([target.program.file, ...argv]);
  const outcome = await run(ctx, target, argv, ctx.config.readTimeoutSeconds);
  const base = { ...where(target), command };
  if (outcome.code !== 0 || outcome.timedOut || outcome.aborted)
    return failure(command, outcome, base);
  const lines = outcome.stdout.split("\n").filter((line) => line.trim() !== "");
  const grid = table(
    ["address", "type", "kind"],
    lines.map((line) => {
      const parts = ADDRESS_PARTS.exec(line);
      return [line, parts?.[2] ?? "", parts?.[1] ? "data" : "managed"];
    }),
    ctx.config.rows,
  );
  return blank({
    ...base,
    type: "state",
    columns: grid.columns,
    rows: grid.rows,
    truncated: grid.cut || outcome.truncated,
    summary:
      lines.length === 0 ? "The state holds no resources." : plural(lines.length, "resource"),
  });
};

/** tf.state.show: one resource as Terraform prints it (it hides sensitive values; the settings hide more). */
export const stateShow: Tool = async (input, ctx) => {
  const args = argumentsOf(input, ["dir", "workspace", "address"]);
  const target = targetOf(ctx, args);
  const what = address(args, "address");
  if (what === undefined) throw new Refusal("address is required");
  await assertProvidersUntracked(target.cwd);
  const argv = ["state", "show", "-no-color", what];
  const command = display([target.program.file, ...argv]);
  const outcome = await run(ctx, target, argv, ctx.config.readTimeoutSeconds);
  const base = { ...where(target), command };
  if (outcome.code !== 0 || outcome.timedOut || outcome.aborted)
    return failure(command, outcome, base);
  return blank({
    ...base,
    type: "state",
    summary: `${what} as recorded in the state.`,
    text: maskLines(outcome.stdout.trim(), ctx.config),
    truncated: outcome.truncated,
  });
};
