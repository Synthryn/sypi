import { display, Refusal } from "./cli.ts";
import { failure, table, blank } from "./result.ts";
import { argumentsOf, run, targetOf, text, where, WORKSPACE } from "./target.ts";
import type { Tool } from "./tools.ts";
import { plural } from "@synthryn/sypi/sdk/host";

/** Workspace names from `workspace list` and the current one (the line marked `*`). */
function parse(output: string): { names: string[]; current: string } {
  const lines = output.split("\n").filter((line) => line.trim() !== "");
  return {
    names: lines.map((line) => line.replace(/^\*/u, "").trim()),
    current:
      lines
        .find((line) => line.startsWith("*"))
        ?.slice(1)
        .trim() ?? "",
  };
}

/** tf.workspace.list: the workspaces of a directory, the current one marked. */
export const workspaceList: Tool = async (input, ctx) => {
  const target = targetOf(ctx, argumentsOf(input, ["dir"]));
  const argv = ["workspace", "list", "-no-color"];
  const command = display([target.program.file, ...argv]);
  const outcome = await run(ctx, target, argv, ctx.config.readTimeoutSeconds, { bare: true });
  const base = { ...where(target), command };
  if (outcome.code !== 0 || outcome.timedOut || outcome.aborted)
    return failure(command, outcome, base);
  const { names, current } = parse(outcome.stdout);
  const grid = table(
    ["workspace", "current"],
    names.map((name) => [name, name === current ? "current" : ""]),
    ctx.config.rows,
  );
  return blank({
    ...base,
    workspace: current || base.workspace,
    type: "workspaces",
    columns: grid.columns,
    rows: grid.rows,
    truncated: grid.cut,
    summary: `${plural(names.length, "workspace")}, current ${current || "unknown"}.`,
  });
};

/** tf.workspace.select: makes another existing workspace the directory's current one (later calls act on its state). */
export const workspaceSelect: Tool = async (input, ctx) => {
  const args = argumentsOf(input, ["dir", "name"]);
  const target = targetOf(ctx, args);
  const name = text(args, "name", WORKSPACE, "a Terraform workspace name");
  if (name === undefined) throw new Refusal("name is required");
  const listed = await workspaceList({ dir: target.dir }, ctx);
  if (listed.status !== "ok") return listed;
  if (!listed.rows.some((row) => row[0] === name))
    throw new Refusal(
      `There is no workspace ${name} in ${target.dir} (${listed.rows.map((row) => row[0]).join(", ")}). Nothing was changed.`,
    );
  const argv = ["workspace", "select", "-no-color", name];
  const command = display([target.program.file, ...argv]);
  const outcome = await run(ctx, target, argv, ctx.config.readTimeoutSeconds, { bare: true });
  const base = { ...where(target), workspace: name, command };
  if (outcome.code !== 0 || outcome.timedOut || outcome.aborted)
    return failure(command, outcome, base);
  return blank({
    ...base,
    type: "workspace",
    summary: `Now on workspace ${name} in ${target.dir}. A plan saved for another workspace still applies only to its own.`,
    text: outcome.stdout.trim(),
  });
};
