import type { PluginHostJson } from "sypi/sdk/host";
import { display, Refusal } from "./cli.ts";
import type { Configuration } from "./config.ts";
import { maskLines, review, reviewText, total, type Review } from "./review.ts";
import { blank, clip, failure, plural, table, type Result } from "./result.ts";
import { address, argumentsOf, flag, run, targetOf, where, type Ctx } from "./target.ts";

export type Tool = (input: PluginHostJson, ctx: Ctx) => Promise<Result>;

const counts = (found: Review) => ({
  create: found.counts.create,
  update: found.counts.update,
  delete: found.counts.delete,
  replace: found.counts.replace,
});

/** "2 to add, 1 to change" for the kinds that have changes. */
export function describeCounts(found: Pick<Review, "counts">, config: Configuration): string {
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

/** tf.plan: `plan -out` into the package's folder, read back as a review, saved under a digest. */
export const plan: Tool = async (input, ctx) => {
  const args = argumentsOf(input, ["dir", "workspace", "destroy", "refresh"]);
  const target = targetOf(ctx, args);
  const { config } = ctx;
  const scratch = ctx.plans.scratch();
  const argv = [
    "plan",
    "-input=false",
    "-no-color",
    "-detailed-exitcode",
    `-lock-timeout=${config.lockTimeoutSeconds}s`,
    `-out=${scratch}`,
    ...(flag(args, "destroy") ? ["-destroy"] : []),
    ...(flag(args, "refresh") === false ? ["-refresh=false"] : []),
  ];
  const shown = display([target.program.file, ...argv.filter((part) => !part.startsWith("-out="))]);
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
  const json = await run(
    ctx,
    target,
    ["show", "-json", "-no-color", scratch],
    config.readTimeoutSeconds,
  );
  if (json.code !== 0) return failure(`${shown} (reading the plan)`, json, base);
  let found: Review;
  try {
    found = review(json.stdout, config);
  } catch {
    return failure(
      `${shown} (reading the plan)`,
      { ...json, stderr: "The plan was not valid JSON." },
      base,
    );
  }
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
  ctx.remember(found, saved.digest, target.dir);
  const grid = table(PLAN_COLUMNS, planRows(found, config), config.rows);
  return blank({
    ...base,
    ...counts(found),
    type: "plan",
    digest: saved.digest,
    columns: grid.columns,
    rows: grid.rows,
    truncated: grid.cut || json.truncated,
    summary: `${plural(total(found.counts), "resource")} change: ${describeCounts(found, config)}. Saved as ${saved.digest}; tf.apply takes this digest after review.`,
    text: clip(reviewText(found, config), 60000),
  });
};

/** tf.validate: `validate -json`, the diagnostics as a table. */
export const validate: Tool = async (input, ctx) => {
  const target = targetOf(ctx, argumentsOf(input, ["dir"]));
  const argv = ["validate", "-json", "-no-color"];
  const command = display([target.program.file, ...argv]);
  const outcome = await run(ctx, target, argv, ctx.config.readTimeoutSeconds);
  const base = { ...where(target), command };
  if (outcome.timedOut || outcome.aborted) return failure(command, outcome, base);
  let report: {
    valid?: boolean;
    error_count?: number;
    warning_count?: number;
    diagnostics?: {
      severity?: string;
      summary?: string;
      detail?: string;
      range?: { filename?: string; start?: { line?: number } };
    }[];
  };
  try {
    report = JSON.parse(outcome.stdout) as typeof report;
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

/** One resource address as `address · type · kind`. */
const ADDRESS_PARTS = /(?:^|\.)(data\.)?([a-z][a-z0-9_]*)\.[^.[\]]+(?:\[.*\])?$/u;

/** tf.state.list */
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
