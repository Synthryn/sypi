// Experiments end to end on the real runtime: in a small git project the model opens a session (a
// benchmark that reads two flag files), logs a baseline, keeps a faster idea (committed), discards a
// slower one (its file removed), reads the results table; /experiments shows the runs, the next
// request carries the session state, the Stop button silences it and the model is then refused a run.
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  autoApprove,
  capture,
  check,
  connect,
  findAction,
  installPlugin,
  pluginCommand,
  sendMessage,
  sleep,
  transcript,
  until,
  useFakeModel,
  viewAction,
} from "./lib.mjs";

const BENCH =
  "if [ -f slow.flag ]; then echo METRIC latency_ms=150; elif [ -f fast.flag ]; then echo METRIC latency_ms=40.5; else echo METRIC latency_ms=100; fi; echo ASI run=$EXPERIMENT_RUN";
const create = (path) => ({
  tool: "write",
  args: { path, mode: "create", expectedRevision: "target-absent", content: "on\n" },
});
const log = (status, description) => ({
  tool: "experiments.log",
  args: { status, description, asi: ["hypothesis=less work per request"] },
});

export const scripts = {
  "open the session": {
    steps: [
      {
        tool: "experiments.init",
        args: {
          name: "Request latency",
          command: BENCH,
          metric: "latency_ms",
          unit: "ms",
          direction: "lower",
          goal: "Cut request latency",
          scopePaths: ["*.flag"],
        },
      },
    ],
    final: "Session open.",
  },
  "set the baseline": {
    steps: [{ tool: "experiments.run", args: {} }, log("keep", "baseline")],
    final: "Baseline recorded.",
  },
  "try the fast path": {
    steps: [create("fast.flag"), { tool: "experiments.run", args: {} }, log("keep", "fast path")],
    final: "Kept the fast path.",
  },
  "try the slow idea": {
    steps: [
      create("slow.flag"),
      { tool: "experiments.run", args: {} },
      log("discard", "slow idea"),
    ],
    final: "Discarded the slow idea.",
  },
  "show the results": {
    steps: [{ tool: "experiments.results", args: {} }],
    final: "Here are the results.",
  },
  "run once more": {
    steps: [{ tool: "experiments.run", args: {} }],
    final: "Tried to run.",
  },
};

/** The newest /experiments panel as one JSON string. */
async function panel({ plugins }) {
  const { snapshot } = await plugins.contributionSnapshot("qualify");
  const views = snapshot.deliveries.filter(
    ({ delivery }) => delivery.kind === "panel" && delivery.view.scope.viewId === "experiments",
  );
  return JSON.stringify(views.at(-1)?.delivery.view.root ?? "");
}

export async function experiments({ run, out, model, log: say, fakeModel }) {
  const git = (...args) =>
    execFileSync("git", ["-c", "commit.gpgsign=false", ...args], {
      cwd: run.workspace,
      encoding: "utf8",
    });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "qualify@example.com");
  git("config", "user.name", "Qualify");
  writeFileSync(join(run.workspace, "README.md"), "# Service\n");
  git("add", "-A");
  git("commit", "-q", "-m", "start");

  const client = await connect(run.state);
  await useFakeModel(client, model);
  await installPlugin(client, "experiments");
  await sleep(1500);
  const shot = (name, options = {}) =>
    say(
      capture(run, join(out, name), {
        settle: 3,
        rows: 50,
        cellsOnly: true,
        timeout: 12,
        ...options,
      }),
    );
  const marks = () =>
    fakeModel
      .output()
      .split("\n")
      .filter((line) => line.startsWith("SYS "));
  const stop = autoApprove(client);

  await sendMessage(client, "please open the session");
  check(
    "the session got its own branch",
    git("rev-parse", "--abbrev-ref", "HEAD").trim() === "experiments/request-latency",
  );
  await sendMessage(client, "please set the baseline");
  await sendMessage(client, "please try the fast path");
  await sendMessage(client, "please try the slow idea");
  await sendMessage(client, "please show the results");
  const tools = (await transcript(client)).filter((entry) => entry.kind === "tool");
  const result = (pattern) => tools.some((entry) => pattern.test(entry.content));
  check("the baseline run read the metric 100", result(/"metric":"100"/u));
  check(
    "the fast idea (40.5 ms) logged keep, 59.5% better than baseline",
    result(/"change":"\+59.5%"/u),
  );
  check("the results table lists the three runs", result(/"count":3/u) && result(/slow idea/u));
  check(
    "the kept idea is a commit that holds exactly its file",
    git("show", "--name-only", "--format=%s", "HEAD").includes("fast.flag") &&
      git("log", "--format=%s", "-1").startsWith("experiment(#2): fast path"),
  );
  check("the discarded idea's file was removed", !existsSync(join(run.workspace, "slow.flag")));
  check("the tree is clean again", git("status", "--porcelain").trim() === "");
  check("the session state reached the model's requests", marks().length > 0);
  shot("experiments-1-transcript.png", { rows: 80 });

  await pluginCommand(client, "experiments", "");
  const listed = await panel(client);
  check(
    "/experiments shows the session, the runs with their change and the commit",
    listed.includes("Request latency") &&
      listed.includes("+59.5%") &&
      listed.includes("slow idea") &&
      listed.includes("discard") &&
      listed.includes("Stop the session"),
  );
  shot("experiments-2-panel.png");

  const before = marks().length;
  await viewAction(
    client,
    await until("the Stop button", () => findAction(client, "experiments", /^stop$/u)),
    { kind: "press" },
  );
  await until("the stopped session", async () =>
    (await panel(client)).includes("Resume the session"),
  );
  await sendMessage(client, "please run once more");
  const refused = (await transcript(client))
    .filter((entry) => entry.kind === "tool")
    .some((entry) => /session is stopped/u.test(entry.content));
  check("a stopped session refuses another run", refused);
  check("a stopped session is no longer announced to the model", marks().length === before);
  shot("experiments-3-stopped.png");
  stop();
}
