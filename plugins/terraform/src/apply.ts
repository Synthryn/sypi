import { resolve } from "node:path";
import { cliEnv, display, findProgram, Refusal } from "./cli.ts";
import { blank } from "./result.ts";
import { isDigest } from "./store.ts";
import { argumentsOf, assertProvidersUntracked, guard, place } from "./target.ts";
import type { Tool } from "./tools.ts";
import { clip } from "@synthryn/sypi/sdk/host";

/** Headroom the host keeps for its own reply, so a waiting call answers before its deadline. */
const MARGIN_MS = 3000;

/** The line that says how an apply went. */
const verdict = (output: string): string =>
  /^(Apply complete!.*|Destroy complete!.*)$/mu.exec(output)?.[1] ??
  /^Error: (.*)$/mu.exec(output)?.[0] ??
  "";

/**
 * tf.apply: runs a saved plan file, only the one whose digest `tf.plan` returned, for the directory and
 * workspace it was made for. It runs as a host job (output streams to the Jobs tray) and the call waits
 * for it while the host's deadline allows; past that the apply keeps running and the result says so.
 */
export const apply: Tool = async (input, ctx) => {
  const args = argumentsOf(input, ["digest", "dir"]);
  const { config } = ctx;
  const digest = args["digest"];
  if (!isDigest(digest)) throw new Refusal("digest is the 32 characters tf.plan returned");
  const saved = ctx.plans.load(digest, config.planMaxAgeMinutes * 60_000);
  if (args["dir"] !== undefined && args["dir"] !== saved.dir)
    throw new Refusal(
      `That plan was made for ${saved.dir}, not ${JSON.stringify(args["dir"])}: nothing was applied.`,
    );
  const program = findProgram(config);
  const target = {
    dir: saved.dir,
    cwd: resolve(ctx.root, saved.dir),
    workspace: saved.workspace,
    protected: place(config, saved.dir, saved.workspace).protected,
    program,
  };
  await assertProvidersUntracked(target.cwd);
  const asked = Date.now();
  await guard(config, target, ctx.confirm);
  // The plan file could have been replaced while the question was open.
  ctx.plans.load(digest, config.planMaxAgeMinutes * 60_000);
  // The question came out of the time the host leaves this call.
  const remainingMs = ctx.remainingMs - (Date.now() - asked);
  if (program.name !== saved.tool)
    throw new Refusal(
      `That plan was made by ${saved.tool}, which is not the program the settings select (${program.name}): run tf.plan again.`,
    );
  const key = `${saved.dir}\n${saved.workspace}`;
  if (ctx.applying.has(key))
    throw new Refusal(`An apply is already running for ${saved.dir} (${saved.workspace}).`);
  const argv = [
    "apply",
    "-input=false",
    "-no-color",
    `-lock-timeout=${config.lockTimeoutSeconds}s`,
    ctx.plans.file(digest),
  ];
  const command = display([program.file, ...argv.slice(0, -1), `<plan ${digest}>`]);
  const id = ctx.jobs.next();
  try {
    await ctx.register(id, `${program.name} apply ${saved.dir} (${saved.workspace})`);
  } catch {
    // Nothing would show the output, and an apply nobody can watch or stop is not started.
    throw new Refusal("The host did not accept the apply as a job, so it was not started.");
  }
  ctx.applying.add(key);
  const finished = ctx.jobs.start(id, [program.file, ...argv], {
    env: cliEnv(config, saved.workspace),
    cwd: target.cwd,
    limitMs: config.applyTimeoutSeconds * 1000,
    keepChars: config.outputBytes,
  });
  void finished.then((end) => {
    ctx.applying.delete(key);
    // A plan is single use: what it did is in the state now.
    if (end.status === "exited" && end.code === 0) ctx.plans.drop(digest);
    return end;
  });
  const base = {
    tool: program.name,
    dir: saved.dir,
    workspace: saved.workspace,
    protected: target.protected,
    command,
    digest,
    job: id,
    create: saved.counts.create,
    update: saved.counts.update,
    delete: saved.counts.delete,
    replace: saved.counts.replace,
  };
  const giveUp = Promise.withResolvers<undefined>();
  const timer = setTimeout(
    () => giveUp.resolve(undefined),
    Math.max(1000, Math.min(config.applyTimeoutSeconds * 1000, remainingMs - MARGIN_MS)),
  );
  timer.unref();
  ctx.signal?.addEventListener("abort", () => giveUp.resolve(undefined), { once: true });
  const waited = await Promise.race([finished, giveUp.promise]);
  clearTimeout(timer);
  if (waited === undefined)
    return blank({
      ...base,
      type: "apply",
      status: "running",
      exitCode: null,
      summary: `The apply is still running as job ${id}: follow it in the Jobs tray (stop interrupts it). Do not start another apply for ${saved.dir} until it ends.`,
    });
  const tail = clip(waited.output.trim(), 60000);
  const ok = waited.status === "exited" && waited.code === 0;
  return blank({
    ...base,
    type: "apply",
    status: ok ? "ok" : waited.status === "timed_out" ? "timed_out" : "failed",
    exitCode: waited.code,
    summary: ok
      ? verdict(waited.output) || "The apply finished."
      : `The apply ${waited.status === "cancelled" ? "was stopped" : waited.status === "timed_out" ? `was interrupted after ${config.applyTimeoutSeconds} s` : `failed (exit ${waited.code ?? "none"})`}${verdict(waited.output) === "" ? "" : `: ${verdict(waited.output)}`}. The plan is kept: if the state changed Terraform refuses it as stale, then plan again.`,
    text: tail,
    truncated: waited.output.length >= config.outputBytes,
  });
};
