import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostScope,
} from "@synthryn/sypi/sdk/host";
import { afterEach, expect, it, vi } from "vitest";
import { applyReply } from "../src/agent.ts";
import { runBench, type Bench } from "../src/bench.ts";
import { Autoresearch } from "../src/controller.ts";
import { runExperiment, type Agent } from "../src/engine.ts";
import { Worktrees } from "../src/git.ts";
import { Host, type Request } from "../src/host.ts";
import { extractorOf, improves } from "../src/metric.ts";
import { settingsOf, type Settings } from "../src/settings.ts";
import { Store } from "../src/store.ts";

const boxes: string[] = [];
afterEach(() => boxes.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** A user checkout with one commit; its benchmark prints METRIC <score.txt>. */
function fixture() {
  const root = realpathSync(mkdtempSync(join(realpathSync(tmpdir()), "sypi-autoresearch-")));
  boxes.push(root);
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  // Written, not set by two more `git config` runs: every git process costs a test time.
  appendFileSync(join(repo, ".git", "config"), "[user]\n\temail = t@t\n\tname = t\n");
  writeFileSync(join(repo, "score.txt"), "10\n");
  writeFileSync(
    join(repo, "bench.mjs"),
    'import {readFileSync} from "node:fs"; console.log("METRIC " + readFileSync("score.txt","utf8").trim());',
  );
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "base");
  return { root, repo, store: new Store(join(root, "data")), git: new Worktrees(repo) };
}

const settings = (over: Partial<Settings> = {}): Settings => ({
  ...settingsOf({}),
  benchmark: "node bench.mjs",
  metric: "regex:METRIC (\\S+)",
  ...over,
});

/** The fake agent step: writes the next score into the worktree it is given. */
function scripted(scores: number[], seen: string[] = []): Agent {
  const queue = [...scores];
  return async (_context, cwd) => {
    seen.push(cwd);
    const next = queue.shift();
    if (next !== undefined) writeFileSync(join(cwd, "score.txt"), `${next}\n`);
  };
}

/** What `node bench.mjs` prints, without a node process per step where the run itself is under test. */
const scoreBench: Bench = async (_argv, cwd) => ({
  output: `METRIC ${readFileSync(join(cwd, "score.txt"), "utf8").trim()}`,
  failure: "",
});

const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
/** Everything of the user's checkout that a run could change: HEAD, branch list, index bytes, files. */
function snapshot(repo: string) {
  const files = readdirSync(repo, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !join(e.parentPath, e.name).includes("/.git/"))
    .map((e) => join(e.parentPath, e.name));
  return {
    head: readFileSync(join(repo, ".git", "HEAD"), "utf8"),
    sha: git(repo, "rev-parse", "HEAD"),
    branches: git(repo, "branch", "--format=%(refname)", "--list", "main"),
    index: sha(join(repo, ".git", "index")),
    status: git(repo, "status", "--porcelain"),
    stash: git(repo, "stash", "list"),
    files: files.map((f) => [f, sha(f)]),
  };
}

const maxAgent: Agent = async (context, cwd) => {
  if (context.iteration === 1) writeFileSync(join(cwd, "score.txt"), "5\n"); // worse for max
  if (context.iteration === 2) {
    writeFileSync(join(cwd, "extra.txt"), "x");
    writeFileSync(join(cwd, "bench.mjs"), "process.exit(3)");
  }
  if (context.iteration === 3) writeFileSync(join(cwd, "score.txt"), "12\n");
};

const slowAgent: Agent = async (context, cwd) => {
  await Promise.resolve();
  if (context.iteration === 1)
    writeFileSync(join(cwd, "bench.mjs"), "setTimeout(() => console.log('METRIC 1'), 10000)");
};

it("extracts the metric by regex or JSON path and compares in either direction", () => {
  expect(extractorOf("regex:took (\\d+\\.\\d+)ms")("run 1\ntook 12.5ms\ntook 11.25ms\n")).toBe(
    11.25,
  );
  expect(extractorOf("regex:\\d+")("ok 7")).toBe(7);
  expect(extractorOf("regex:took (\\d+)")("nothing")).toBeUndefined();
  expect(extractorOf("json:stats.p95[1]")('{"stats":{"p95":[1,2.5]}}')).toBe(2.5);
  expect(extractorOf("json:score")('building...\n{"score": 3}\n')).toBe(3);
  expect(extractorOf("json:score")('{"score": "n/a"}')).toBeUndefined();
  expect(() => extractorOf("score")).toThrow(/regex/);
  expect(improves("min", 1, 2)).toBe(true);
  expect(improves("min", 2, 2)).toBe(false);
  expect(improves("max", 3, 2)).toBe(true);
  expect(improves("max", 1, 2)).toBe(false);
});

it("keeps an improvement as a commit on autoresearch/<name> and discards the rest in the worktree", async () => {
  const t = fixture();
  const seen: string[] = [];
  const { meta, results } = await runExperiment(
    { git: t.git, store: t.store, bench: scoreBench, agent: scripted([8, 9, 7], seen) },
    "speed",
    "make it fast",
    settings({ maxIterations: 3 }),
    new AbortController().signal,
  );
  expect(results.map((r) => [r.iteration, r.metric, r.kept])).toEqual([
    [0, 10, true],
    [1, 8, true],
    [2, 9, false],
    [3, 7, true],
  ]);
  expect(meta.branch).toBe("autoresearch/speed");
  expect(meta.ended).toMatch(/limit of 3 iterations/);
  expect(meta.best).toEqual({ commit: git(meta.worktree, "rev-parse", "HEAD"), metric: 7 });
  expect(git(t.repo, "log", "--format=%s", "autoresearch/speed")).toMatch(/#3: 7[\s\S]*#1: 8/);
  // The discarded run (9) left no trace in the worktree, and every step ran there.
  expect(readFileSync(join(meta.worktree, "score.txt"), "utf8")).toBe("7\n");
  expect(git(meta.worktree, "status", "--porcelain")).toBe("");
  expect(new Set(seen)).toEqual(new Set([meta.worktree]));
  // Persisted per experiment.
  expect(t.store.results("speed")).toEqual(results);
  expect(t.store.meta("speed")?.best?.metric).toBe(7);
  expect(results.every((r) => r.commit.length === 40 && r.durationMs >= 0)).toBe(true);
});

it("treats max as better and discards new files and failed or no-number runs", async () => {
  const t = fixture();
  const { results } = await runExperiment(
    { git: t.git, store: t.store, bench: runBench, agent: maxAgent },
    "up",
    "raise",
    settings({ direction: "max", maxIterations: 4 }),
    new AbortController().signal,
  );
  expect(results.map((r) => [r.metric, r.kept, r.note])).toEqual([
    [10, true, "baseline"],
    [5, false, "not better"],
    [null, false, "exit 3"],
    [12, true, "improved"],
    [null, false, "no change"],
  ]);
  const worktree = t.store.meta("up")?.worktree ?? "";
  expect(git(worktree, "ls-files")).not.toMatch(/extra/);
});

it("stops at the iteration cap", async () => {
  const t = fixture();
  const cap = await runExperiment(
    { git: t.git, store: t.store, bench: scoreBench, agent: scripted([9, 8, 7]) },
    "cap",
    "g",
    settings({ maxIterations: 2 }),
    new AbortController().signal,
  );
  expect(cap.results).toHaveLength(3);
  expect(cap.meta.ended).toMatch(/2 iterations/);
});

it("stops once its agent steps have used the token budget", async () => {
  const t = fixture();
  let steps = 0;
  const spending: Agent = async (context, cwd) => {
    steps++;
    writeFileSync(join(cwd, "score.txt"), `${9 - context.iteration}\n`);
    return { usage: { tokens: 600 } };
  };
  const { meta } = await runExperiment(
    { git: t.git, store: t.store, bench: scoreBench, agent: spending },
    "spend",
    "g",
    settings({ budget: { usageBudget: 1000, maxCostUsd: 0 }, maxIterations: 5 }),
    new AbortController().signal,
  );
  expect(steps).toBe(2);
  expect(meta.ended).toBe("reached the budget of 1000 tokens");
  expect(meta.spend?.tokens).toBe(1200);
});

it("stops at the wall-time cap", async () => {
  const t = fixture();
  let now = 0;
  const slow: Agent = async (context, cwd) => {
    now += 40_000;
    writeFileSync(join(cwd, "score.txt"), `${9 - context.iteration}\n`);
  };
  const wall = await runExperiment(
    { git: t.git, store: t.store, bench: scoreBench, agent: slow, clock: () => now },
    "wall",
    "g",
    settings({ maxMinutes: 1, maxIterations: 50 }),
    new AbortController().signal,
  );
  expect(wall.meta.ended).toMatch(/1 minute limit/);
  expect(wall.results.length).toBeLessThan(10);
});

it("stops when the person stops it, leaving the worktree clean", async () => {
  const t = fixture();

  const stop = new AbortController();
  const stopping: Agent = async (_c, cwd) => {
    writeFileSync(join(cwd, "score.txt"), "1\n");
    stop.abort();
  };
  const stopped = await runExperiment(
    { git: t.git, store: t.store, bench: scoreBench, agent: stopping },
    "halt",
    "g",
    settings(),
    stop.signal,
  );
  expect(stopped.meta.ended).toBe("stopped");
  expect(git(stopped.meta.worktree, "status", "--porcelain")).toBe("");
});

it("stops a benchmark that outlives its per-run timeout and discards the change", async () => {
  const t = fixture();
  const limits: number[] = [];
  // Only the changed benchmark is held to the limit: a slow machine must not time the baseline out.
  const bench: Bench = (argv, cwd, timeoutMs, signal) => {
    limits.push(timeoutMs);
    return runBench(argv, cwd, limits.length === 1 ? 60_000 : timeoutMs, signal);
  };
  const { results } = await runExperiment(
    { git: t.git, store: t.store, bench, agent: slowAgent },
    "slow",
    "g",
    settings({ maxIterations: 1, runTimeout: 1 }),
    new AbortController().signal,
  );
  expect(results[1]).toMatchObject({ metric: null, kept: false, note: "timed out after 1s" });
  expect(limits).toEqual([1000, 1000]);
});

it("refuses to change the user's checkout or branch, and allows the same operation in the worktree", async () => {
  const t = fixture();
  const { branch, base } = await t.git.create("guard", join(t.root, "wt"));
  expect(branch).toBe("autoresearch/guard");
  writeFileSync(join(t.repo, "score.txt"), "dirty\n");
  writeFileSync(join(t.root, "wt", "score.txt"), "dirty\n");
  const before = snapshot(t.repo);
  await expect(t.git.discard(t.repo)).rejects.toThrow(/main checkout/);
  await expect(t.git.commit(t.repo, "x")).rejects.toThrow(/main checkout/);
  await expect(t.git.dirty(t.repo)).rejects.toThrow(/main checkout/);
  expect(snapshot(t.repo)).toEqual(before);
  await expect(t.git.discard(join(t.root, "wt"))).resolves.toBeUndefined();
  expect(readFileSync(join(t.root, "wt", "score.txt"), "utf8")).toBe("10\n");
  expect(await t.git.head(join(t.root, "wt"))).toBe(base);
  // Even on an autoresearch/* branch, a main checkout is refused; a plain branch in a worktree too.
  git(t.repo, "checkout", "-q", "-b", "autoresearch/mine");
  await expect(t.git.discard(t.repo)).rejects.toThrow(/main checkout/);
  git(t.repo, "checkout", "-q", "main");
  git(t.repo, "worktree", "add", "-q", "-b", "feature", join(t.root, "other"));
  await expect(t.git.discard(join(t.root, "other"))).rejects.toThrow(/not an autoresearch/);
  await expect(t.git.create("../x", join(t.root, "bad"))).rejects.toThrow(/name is/);
  await expect(t.git.create("guard", join(t.root, "again"))).rejects.toThrow(/already exists/);
});

it("leaves the user's checkout HEAD, index and files byte-identical after a run", async () => {
  const t = fixture();
  writeFileSync(join(t.repo, "score.txt"), "uncommitted\n"); // the user's own work in progress
  writeFileSync(join(t.repo, "untracked.txt"), "mine");
  git(t.repo, "add", "untracked.txt");
  writeFileSync(join(t.repo, "untracked.txt"), "mine, edited");
  const before = snapshot(t.repo);
  const { results } = await runExperiment(
    { git: t.git, store: t.store, bench: scoreBench, agent: scripted([8, 9, 7]) },
    "safe",
    "g",
    settings({ maxIterations: 3 }),
    new AbortController().signal,
  );
  expect(results.filter((r) => r.kept)).toHaveLength(3);
  expect(snapshot(t.repo)).toEqual(before);
  expect(git(t.repo, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
});

it("asks before running, and a refusal creates nothing", async () => {
  const t = fixture();
  const ask = (confirmed: boolean, rule?: string, sandbox = true) => {
    const asked: string[] = [];
    const prepared: string[][] = [];
    let kind = "";
    const request = (async (method: string, params: Record<string, unknown>) => {
      if (method === "host.configuration.read")
        return {
          configuration: {
            benchmark: "node bench.mjs",
            metric: "regex:METRIC (\\S+)",
            maxIterations: 1,
            sandbox,
          },
        };
      if (method === "host.effect.admit") {
        const effect = params["effect"] as PluginHostEffectSpec;
        kind = effect.kind;
        if (effect.kind === "command.prepare") prepared.push([...effect.argv, effect.cwd]);
        else asked.push((effect as { message?: string }).message ?? "");
        return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
      }
      if (kind === "command.prepare")
        return rule === undefined
          ? { status: "completed", value: { executable: "node", argv: ["bench.mjs"] } }
          : { status: "failed", reason: rule };
      return {
        status: "completed",
        value: { outcome: "answered", selected: [], text: null, confirmed },
      };
    }) as Request;
    const host = new Host(
      { instanceId: "i", profileId: "p" } as unknown as PluginHostInstance,
      request,
    );
    const app = new Autoresearch(host, t.store, runBench, t.repo, undefined, () => scripted([5]));
    const call = (text: string) =>
      app.invoke("o", {} as PluginHostScope, text, new AbortController().signal);
    return { call, asked, prepared };
  };
  const no = ask(false);
  expect(await no.call("start a speed up")).toMatch(/Not approved/);
  expect(no.asked[0]).toMatch(/node bench\.mjs/);
  expect(git(t.repo, "branch", "--list", "autoresearch/*")).toBe("");
  const yes = ask(true);
  expect(await yes.call("start a speed up")).toMatch(
    /ended: reached the limit of 1 iterations.*best 5/s,
  );
  // The host prepares the command once, for the worktree, however many runs follow.
  expect(yes.prepared).toEqual([["node", "bench.mjs", t.store.path("a", "worktree")]]);
  const ruled = ask(true, "Your rules deny this command.");
  expect(await ruled.call("start b speed up")).toMatch(
    /may not run: Your rules deny.*no baseline/s,
  );
  const outside = ask(true, "never asked", false);
  expect(await outside.call("start c speed up")).toMatch(/best 5/);
  expect(outside.prepared).toEqual([]);
  expect(await yes.call("status")).toMatch(/Branch autoresearch\//);
  expect(await yes.call("start")).toMatch(/Use \/autoresearch/);
});

it("writes only inside the worktree when applying a model reply", () => {
  const t = fixture();
  expect(applyReply("=== FILE: src/a.txt ===\nhello\n=== END ===", t.repo)).toEqual(["src/a.txt"]);
  expect(readFileSync(join(t.repo, "src", "a.txt"), "utf8")).toBe("hello\n");
  for (const path of ["../escape.txt", "/tmp/escape.txt", ".git/config"])
    expect(() => applyReply(`=== FILE: ${path} ===\nx\n=== END ===`, t.repo)).toThrow(/outside/);
  expect(dirname(t.repo)).toBe(t.root);
});

const reply = (path: string) => `=== FILE: ${path} ===\nOWNED\n=== END ===`;

it("refuses writes through a symlink, even a final one, and creates nothing outside", () => {
  const t = fixture();
  const wt = join(t.root, "wt");
  mkdirSync(wt);
  const outside = join(t.root, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "f.txt"), "keep\n");
  symlinkSync(join(outside, "f.txt"), join(wt, "link.txt"));
  symlinkSync(outside, join(wt, "dirlink"));
  expect(() => applyReply(reply("link.txt"), wt)).toThrow(/symlink/);
  expect(() => applyReply(reply("dirlink/new/x.txt"), wt)).toThrow(/symlink/);
  expect(readFileSync(join(outside, "f.txt"), "utf8")).toBe("keep\n");
  expect(existsSync(join(outside, "new"))).toBe(false);
  expect(applyReply(reply("deep/er/ok.txt"), wt)).toEqual(["deep/er/ok.txt"]);
  expect(readFileSync(join(wt, "deep/er/ok.txt"), "utf8")).toBe("OWNED\n");
});

it("refuses .git in any case or depth, and allows names that merely contain it", () => {
  const t = fixture();
  for (const path of [".GIT", ".Git/config", "sub/.git/x"])
    expect(() => applyReply(reply(path), t.repo)).toThrow(/outside/);
  expect(applyReply(reply("gitignore.txt"), t.repo)).toEqual(["gitignore.txt"]);
});

it("refuses to run git once the worktree's .git file is redirected, leaving the checkout untouched", async () => {
  const t = fixture();
  const wt = join(t.root, "wt");
  await t.git.create("tamper", wt);
  const real = git(wt, "rev-parse", "--absolute-git-dir");
  const fake = join(t.root, "fake-gitdir");
  execFileSync("cp", ["-R", real, fake]);
  writeFileSync(join(fake, "commondir"), `${join(t.repo, ".git")}\n`);
  writeFileSync(join(fake, "config"), `[core]\n\tworktree = ${t.repo}\n`);
  writeFileSync(join(wt, ".git"), `gitdir: ${fake}\n`);
  writeFileSync(join(t.repo, "score.txt"), "dirty\n");
  const before = snapshot(t.repo);
  await expect(t.git.discard(wt)).rejects.toThrow(/Refused/);
  await expect(t.git.commit(wt, "x")).rejects.toThrow(/Refused/);
  expect(snapshot(t.repo)).toEqual(before);
});

it("kills the whole process tree of a timed-out benchmark", async () => {
  const t = fixture();
  // The grandchild holds a connection to the test: it opens once the grandchild runs and the
  // kernel closes it when the grandchild dies.
  const server = createServer();
  const connected = once(server, "connection") as Promise<[Socket]>;
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const hold = `require("node:net").connect(${port}, "127.0.0.1"); setInterval(() => {}, 1000);`;
  writeFileSync(
    join(t.repo, "tree.mjs"),
    `import {spawn} from "node:child_process";
spawn(process.execPath, ["-e", ${JSON.stringify(hold)}], {stdio: "ignore"}); setInterval(() => {}, 1000);`,
  );
  // The limit runs out only after the grandchild exists, however slowly node started.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let pending: ReturnType<Bench>;
  let closed: Promise<unknown>;
  try {
    pending = runBench(["node", "tree.mjs"], t.repo, 1500, new AbortController().signal);
    const [socket] = await connected;
    closed = once(socket, "close");
    // A killed peer may reset rather than close; "close" still follows.
    socket.on("error", () => {}).resume();
    await vi.advanceTimersByTimeAsync(1500);
  } finally {
    vi.useRealTimers();
  }
  expect((await pending).failure).toMatch(/timed out/);
  await closed;
  server.close();
});

it("an interrupted benchmark that never started kills nothing else", async () => {
  const t = fixture();
  const before = new AbortController();
  before.abort();
  expect((await runBench(["no-such-program-xyz"], t.repo, 1000, before.signal)).failure).toBe(
    "interrupted",
  );
  // Aborting after a failed spawn but before its error event: no pid to kill.
  const during = new AbortController();
  const pending = runBench(["no-such-program-xyz"], t.repo, 1000, during.signal);
  during.abort();
  expect((await pending).failure).toBe("interrupted");
  const missing = await runBench(
    ["no-such-program-xyz"],
    t.repo,
    1000,
    new AbortController().signal,
  );
  expect(missing.failure).toMatch(/could not run/);
  const ran = await runBench(
    ["node", "-e", "console.log(3)"],
    t.repo,
    60_000,
    new AbortController().signal,
  );
  expect(ran).toEqual({ output: "3\n", failure: "" });
});
