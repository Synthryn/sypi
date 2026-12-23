import { execFileSync } from "node:child_process";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, afterAll } from "vitest";
import { JobManager } from "../../../../packages/runtime/src/commands/jobs.ts";
import { createAddressRuntime } from "../../../../packages/runtime/src/addresses/index.ts";
import { createArtifactStore } from "../../../../packages/runtime/src/addresses/kinds-runtime.ts";
import { AgentInbox } from "../../../../packages/runtime/src/addresses/kinds-session.ts";
import { createSkillFiles } from "../../../../packages/runtime/src/addresses/skill-files.ts";
import type { AddressRun } from "../../../../packages/runtime/src/addresses/types.ts";
import { eventually } from "../../../helpers/eventually.ts";

const temporaryRoots: string[] = [];
afterAll(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const state = mkdtempSync(join(tmpdir(), "kinds-files-"));
temporaryRoots.push(state);
const artifacts = join(state, "out");
mkdirSync(artifacts, { mode: 0o700 });
chmodSync(artifacts, 0o700);
const jobs = new JobManager();
const runtime = createAddressRuntime({
  jobs,
  artifacts: createArtifactStore(() => artifacts),
  docsDirectory: undefined,
  inbox: new AgentInbox(),
  agents: {
    children: () => [],
    peers: () => [],
    clients: () => [],
    retarget: () => "",
    childAgents: () => true,
    stop: () => false,
    wake: async () => "refused" as const,
  },
  sessions: {
    list: () => [],
    transcript: async () => undefined,
    search: async () => ({
      hits: [],
      sessions: 0,
      byTool: {},
      byDay: {},
      byModel: {},
      byProject: {},
      truncated: false,
    }),
  },
  history: { list: async () => [], transcript: async () => undefined, own: async () => undefined },
  attachments: { list: async () => undefined },
  plugins: () => [],
});

const makeRun = (overrides: Partial<AddressRun> = {}): AddressRun => ({
  sessionKey: "key-1",
  sessionId: "s1",
  runId: "run-1",
  profileId: "p",
  scope: {} as AddressRun["scope"],
  profile: {} as AddressRun["profile"],
  configRevision: "rev",
  writes: false,
  workspaceRoot: state,
  workspaceReadable: false,
  settings: [],
  skills: [],
  rules: async () => undefined,
  outputs: { list: async () => [], read: async () => undefined },
  ...overrides,
});

// Real child processes feed these jobs, so there is no clock to fake: poll the condition itself.
const until = (met: () => boolean) => eventually(() => expect(met()).toBe(true));

describe("@skills files", () => {
  const skill = mkdtempSync(join(tmpdir(), "skill-"));
  temporaryRoots.push(skill);
  mkdirSync(join(skill, "notes"));
  writeFileSync(join(skill, "SKILL.md"), "Review.");
  writeFileSync(join(skill, "notes", "extra.txt"), "one\ntwo\nthree\n");
  writeFileSync(join(state, "secret.txt"), "secret");
  symlinkSync(join(state, "secret.txt"), join(skill, "link.txt"));
  const info = lstatSync(skill, { bigint: true });
  let revoked = false;
  const skillFiles = createSkillFiles(
    [
      {
        skillId: "review",
        skillDirectory: skill,
        sourceFile: join(skill, "SKILL.md"),
        grantId: "g1",
        directoryIdentity: { device: String(info.dev), inode: String(info.ino) },
      },
    ],
    () => revoked,
  );
  const run = makeRun({ skills: [{ id: "review", text: "Review." }], skillFiles });

  it("reads, lists and locates a selected skill's files; never links or other skills", async () => {
    expect(await runtime.read(run, "@skills/review")).toBe("Review.");
    expect(await runtime.read(run, "@skills/review/notes/extra.txt:2")).toBe("two");
    const listed = await runtime.read(run, "@skills");
    expect(listed).toContain("review/notes/extra.txt");
    expect(listed).not.toContain("link.txt");
    expect(runtime.locate(run, "@skills/review/notes/extra.txt")).toBe(
      join(skill, "notes", "extra.txt"),
    );
    expect(runtime.locate(run, "@skills/review/link.txt")).toBeUndefined();
    await expect(runtime.read(run, "@skills/review/link.txt")).rejects.toThrow(/no such file/u);
    await expect(runtime.read(run, "@skills/other/SKILL.md")).rejects.toThrow(/not selected/u);
    await expect(runtime.read(run, "@skills/review/..%2Fsecret.txt")).rejects.toThrow(
      /no such file/u,
    );
    const entries = await runtime.entries(run, "@skills");
    expect(entries?.entries.some((entry) => entry.text.includes("three"))).toBe(true);
  });

  it("stops serving files once the skill's grant is revoked", async () => {
    revoked = true;
    try {
      await expect(runtime.read(run, "@skills/review/notes/extra.txt")).rejects.toThrow(
        /no such file/u,
      );
      expect(await runtime.read(run, "@skills")).not.toContain("extra.txt");
    } finally {
      revoked = false;
    }
  });
});

describe("@jobs streams and stdin", () => {
  const start = (input?: (text: string) => void) => {
    const job = jobs.startExternal({
      sessionKey: "key-1",
      scope: { clientId: "c", submissionId: "s" },
      callId: `call-${Math.random()}`,
      label: "service",
      sink: undefined,
      stop: () => undefined,
      ...(input ? { input } : {}),
    });
    if (job === undefined) throw new Error("job did not start");
    return job.jobId;
  };

  it("keeps stdout and stderr apart and still shows both together", async () => {
    const id = start();
    jobs.report(id, { append: "out 1\n", stream: "stdout" });
    jobs.report(id, { append: "err 1\n", stream: "stderr" });
    jobs.report(id, { append: "out 2\n", stream: "stdout" });
    const run = makeRun();
    expect(await runtime.read(run, `@jobs/${id}/streams`)).toContain("stdout  12 bytes");
    const stdout = await runtime.read(run, `@jobs/${id}/streams/stdout`);
    expect(stdout).toContain("out 2");
    expect(stdout).not.toContain("err 1");
    expect(await runtime.read(run, `@jobs/${id}/streams/stderr:1`)).toContain("err 1");
    expect(await runtime.read(run, `@jobs/${id}`)).toContain("err 1");
    await expect(runtime.read(run, `@jobs/${id}/streams/other`)).rejects.toThrow(
      /stdout or stderr/u,
    );
    await expect(
      runtime.read(makeRun({ sessionKey: "other" }), `@jobs/${id}/streams/stdout`),
    ).rejects.toThrow(/no such job/u);
  });

  it("splits a real command's streams and redacts each", async () => {
    const started = jobs.start({
      sessionKey: "key-1",
      scope: { clientId: "c", submissionId: "s" },
      callId: "real",
      label: "node",
      sink: undefined,
      command: {
        executable: process.execPath,
        argv: ["-e", "console.log('to-out'); console.error('to-err')"],
        cwd: state,
        env: {},
      },
    });
    if (started === undefined) throw new Error("job did not start");
    await jobs.wait({
      sessionKey: "key-1",
      jobIds: [started.jobId],
      timeoutMs: 10_000,
      until: "all",
    });
    const run = makeRun();
    const out = await runtime.read(run, `@jobs/${started.jobId}/streams/stdout`);
    const err = await runtime.read(run, `@jobs/${started.jobId}/streams/stderr`);
    expect(out).toContain("to-out");
    expect(out).not.toContain("to-err");
    expect(err).toContain("to-err");
  });

  it("sends @jobs/<id>/stdin to an interactive shell service and not to a plain one", async () => {
    const spawnJob = (interactive: boolean) => {
      const job = jobs.start({
        sessionKey: "key-1",
        scope: { clientId: "c", submissionId: "s" },
        callId: `svc-${interactive}`,
        label: "echo",
        sink: undefined,
        interactive,
        command: {
          executable: process.execPath,
          argv: ["-e", "process.stdin.on('data', (d) => process.stdout.write('echo:' + d))"],
          cwd: state,
          env: {},
        },
      });
      if (job === undefined) throw new Error("job did not start");
      return job.jobId;
    };
    const id = spawnJob(true);
    const plain = spawnJob(false);
    const run = makeRun({ writes: true });
    await expect(runtime.write(makeRun(), `@jobs/${id}/stdin`, "x\n", "create")).rejects.toThrow(
      /read-only/u,
    );
    await expect(
      runtime.write(
        makeRun({ writes: true, sessionKey: "other" }),
        `@jobs/${id}/stdin`,
        "x\n",
        "create",
      ),
    ).rejects.toThrow(/no such job/u);
    await expect(runtime.write(run, `@jobs/${plain}/stdin`, "x\n", "create")).rejects.toThrow(
      /takes no input/u,
    );
    await runtime.write(run, `@jobs/${id}/stdin`, "ping\n", "create");
    await until(
      () =>
        jobs.output("key-1", id, { offset: 0, limit: 100 })?.text.includes("echo:ping") === true,
    );
    expect(await runtime.read(run, `@jobs/${id}`)).toContain("echo:ping");
    jobs.cancel("key-1", id);
    jobs.cancel("key-1", plain);
  });

  it("closes an interactive job's stdin through @jobs/<id>/eof", async () => {
    const job = jobs.start({
      sessionKey: "key-1",
      scope: { clientId: "c", submissionId: "s" },
      callId: "svc-eof",
      label: "cat",
      sink: undefined,
      interactive: true,
      command: { executable: realpathSync("/bin/cat"), argv: [], cwd: state, env: {} },
    });
    if (job === undefined) throw new Error("job did not start");
    const run = makeRun({ writes: true });
    await until(() => jobs.acceptsInput("key-1", job.jobId));
    await runtime.write(run, `@jobs/${job.jobId}/stdin`, "hi\n", "create");
    expect(await runtime.write(run, `@jobs/${job.jobId}/eof`, "eof", "create")).toContain("closed");
    expect(jobs.acceptsInput("key-1", job.jobId)).toBe(false);
    await until(
      () =>
        jobs.output("key-1", job.jobId, { offset: 0, limit: 100 })?.text.includes("hi") === true,
    );
    expect(jobs.output("key-1", job.jobId, { offset: 0, limit: 100 })?.text).toContain("hi");
  });

  it("stops taking input after EOF and lists eof only while stdin is closable", async () => {
    const job = jobs.start({
      sessionKey: "key-1",
      scope: { clientId: "c", submissionId: "s" },
      callId: "svc-eof-late",
      label: "cat; sleep",
      sink: undefined,
      interactive: true,
      command: {
        executable: realpathSync("/bin/sh"),
        argv: ["-c", "cat; sleep 5"],
        cwd: state,
        env: {},
      },
    });
    if (job === undefined) throw new Error("job did not start");
    const run = makeRun({ writes: true });
    await until(() => jobs.acceptsInput("key-1", job.jobId));
    const eof = { path: `${job.jobId}/eof` };
    expect(await runtime.complete(run, "jobs", `${job.jobId}/`)).toContainEqual(
      expect.objectContaining(eof),
    );
    await runtime.write(run, `@jobs/${job.jobId}/eof`, "eof", "create");
    await expect(runtime.write(run, `@jobs/${job.jobId}/stdin`, "late", "create")).rejects.toThrow(
      /takes no input/u,
    );
    expect(await runtime.complete(run, "jobs", `${job.jobId}/`)).not.toContainEqual(
      expect.objectContaining(eof),
    );
    jobs.cancel("key-1", job.jobId);
  });

  it("does not list eof for a package job that cannot close input", async () => {
    const id = start(() => undefined);
    const rows = await runtime.complete(makeRun({ writes: true }), "jobs", `${id}/`);
    expect(rows).toContainEqual(expect.objectContaining({ path: `${id}/stdin` }));
    expect(rows).not.toContainEqual(expect.objectContaining({ path: `${id}/eof` }));
    jobs.cancel("key-1", id);
  });

  it("sends stdin only to the session's own running job that takes input, once writes are allowed", async () => {
    const sent: string[] = [];
    const id = start((text) => void sent.push(text));
    const quiet = start();
    const run = makeRun({ writes: true });
    await expect(runtime.write(makeRun(), `@jobs/${id}/stdin`, "hi\n", "create")).rejects.toThrow(
      /read-only/u,
    );
    expect(runtime.tier(run, `@jobs/${id}/stdin`, "write")).toBe("exec");
    expect(await runtime.write(run, `@jobs/${id}/stdin`, "hi\n", "create")).toContain("3 bytes");
    expect(sent).toEqual(["hi\n"]);
    await expect(runtime.write(run, `@jobs/${quiet}/stdin`, "hi", "create")).rejects.toThrow(
      /takes no input/u,
    );
    await expect(
      runtime.write(
        makeRun({ writes: true, sessionKey: "other" }),
        `@jobs/${id}/stdin`,
        "x",
        "create",
      ),
    ).rejects.toThrow(/no such job/u);
    await expect(runtime.read(run, `@jobs/${id}/stdin`)).rejects.toThrow(/write-only/u);
    expect(await runtime.complete(run, "jobs", `${id}/`)).toContainEqual(
      expect.objectContaining({ path: `${id}/stdin` }),
    );
    expect(await runtime.complete(run, "jobs", `${quiet}/`)).not.toContainEqual(
      expect.objectContaining({ path: `${quiet}/stdin` }),
    );
    jobs.report(id, { status: "exited", exitCode: 0 });
    await expect(runtime.write(run, `@jobs/${id}/stdin`, "late", "create")).rejects.toThrow(
      /not running/u,
    );
    expect(sent).toEqual(["hi\n"]);
  });
});

describe("@git tags, commits and staged diffs", () => {
  const repo = mkdtempSync(join(tmpdir(), "repo-files-"));
  temporaryRoots.push(repo);
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: repo,
      encoding: "utf8",
    });
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "a.txt"), "x\n");
  git("add", ".");
  git("commit", "-q", "-m", "first commit");
  git("tag", "-a", "v1", "-m", "release one");
  const sha = git("rev-parse", "--short", "HEAD").trim();
  git("branch", "feature/x");
  writeFileSync(join(repo, "a.txt"), "staged\n");
  git("add", "a.txt");
  writeFileSync(join(repo, "b.txt"), "tracked\n");
  git("add", "b.txt");
  writeFileSync(join(repo, "a.txt"), "unstaged\n");
  const open = makeRun({ workspaceRoot: repo, workspaceReadable: true });

  it("reads a tag, a commit and the staged and unstaged diffs apart", async () => {
    expect(await runtime.read(open, "@git/tag/v1")).toContain("release one");
    expect(await runtime.read(open, "@git/tag")).toContain("v1");
    expect(await runtime.read(open, `@git/commit/${sha}`)).toContain("first commit");
    const staged = await runtime.read(open, "@git/diff/staged");
    expect(staged).toContain("+staged");
    expect(staged).not.toContain("+unstaged");
    const unstaged = await runtime.read(open, "@git/diff/unstaged");
    expect(unstaged).toContain("+unstaged");
    expect(unstaged).not.toContain("b.txt");
    expect(await runtime.read(open, "@git/feature/x")).toContain("first commit");
    await expect(runtime.read(open, "@git/commit/--output=x")).rejects.toThrow(/hex/u);
    await expect(runtime.read(open, "@git/tag/--output=x")).rejects.toThrow(/tag name/u);
    await expect(runtime.read(makeRun({ workspaceRoot: repo }), "@git/tag/v1")).rejects.toThrow(
      /read grant/u,
    );
  });

  it("completes branches, tags and recent commits, and only with a workspace grant", async () => {
    const paths = async (prefix: string) =>
      (await runtime.complete(open, "git", prefix)).map((entry) => entry.path);
    expect(await paths("tag/")).toEqual(["tag/v1"]);
    expect(await paths(`commit/${sha.slice(0, 3)}`)).toEqual([`commit/${sha}`]);
    expect(await paths("fea")).toEqual(["feature/x"]);
    expect(await paths("diff/")).toEqual(
      expect.arrayContaining(["diff/staged", "diff/unstaged", "diff/main"]),
    );
    expect(await runtime.complete(makeRun({ workspaceRoot: repo }), "git", "tag/")).toEqual([]);
  });
});

describe("@out saved results as <n>.log", () => {
  const texts = ["alpha\nbeta\ngamma\ndelta", "second"];
  const logs = makeRun({
    writes: true,
    outputs: {
      list: async () => [],
      read: async () => undefined,
      logs: async () => texts.map((_, index) => ({ n: index + 1, callId: `call-${index}` })),
      log: async (n) => texts[n - 1],
    },
  });

  it("lists recent results and pages one by lines", async () => {
    const listing = await runtime.read(logs, "@out");
    expect(listing).toContain("1.log");
    expect(listing).toContain("call-1");
    expect(await runtime.read(logs, "@out/1.log:2-3")).toBe("beta\ngamma");
    expect(await runtime.read(logs, "@out/2.log")).toBe("second");
    await expect(runtime.read(logs, "@out/3.log")).rejects.toThrow(/nothing saved/u);
    expect(runtime.locate(logs, "@out/1.log")).toBeUndefined();
  });

  it("refuses to write an artifact that would shadow a result", async () => {
    await expect(runtime.write(logs, "@out/1.log", "mine", "create")).rejects.toThrow(
      /saved tool result/u,
    );
  });
});

describe("@help availability", () => {
  it("lists skills and git only when the run can use them", async () => {
    const bare = await runtime.read(makeRun(), "@help");
    expect(bare).not.toContain("@skills  ");
    expect(bare).not.toContain("@git  ");
    const full = await runtime.read(
      makeRun({ skills: [{ id: "review", text: "x" }], workspaceReadable: true }),
      "@help",
    );
    expect(full).toContain("@skills  skills selected for this run and their files");
    expect(full).toContain("@git  commits, tags");
    expect(full).toContain("@jobs  background commands: status, output, streams, stdin, mode");
  });
});

describe("@jobs/<id>/mode", () => {
  const start = () => {
    const job = jobs.startExternal({
      sessionKey: "key-1",
      scope: { clientId: "c", submissionId: "s" },
      callId: `call-${Math.random()}`,
      label: "service",
      sink: undefined,
      stop: () => undefined,
    });
    if (job === undefined) throw new Error("job did not start");
    return job.jobId;
  };
  const run = () => makeRun({ writes: true });

  it("lets a job outlive its run, and a stopped run still stops the others", async () => {
    const kept = start();
    const plain = start();
    expect(await runtime.read(run(), `@jobs/${kept}/mode`)).toContain("lifetime session");
    await runtime.write(run(), `@jobs/${kept}/mode`, "detached", "create");
    expect(await runtime.read(run(), `@jobs/${kept}/mode`)).toContain("lifetime detached");
    await jobs.stopForRun("key-1");
    expect(jobs.get("key-1", plain)?.status).toBe("cancelled");
    expect(jobs.get("key-1", kept)?.status).toBe("running");
    await runtime.write(run(), `@jobs/${kept}/mode`, "session", "create");
    await jobs.stopForRun("key-1");
    expect(jobs.get("key-1", kept)?.status).toBe("cancelled");
  });

  it("refuses persist, other words, an ended job and a read-only run", async () => {
    const id = start();
    await expect(runtime.write(run(), `@jobs/${id}/mode`, "persist", "create")).rejects.toThrow(
      /persist is not supported/u,
    );
    await expect(runtime.write(run(), `@jobs/${id}/mode`, "forever", "create")).rejects.toThrow(
      /session, detached/u,
    );
    await expect(
      runtime.write(makeRun(), `@jobs/${id}/mode`, "detached", "create"),
    ).rejects.toThrow(/read-only/u);
    jobs.report(id, { status: "exited", exitCode: 0 });
    await expect(runtime.write(run(), `@jobs/${id}/mode`, "detached", "create")).rejects.toThrow(
      /not running/u,
    );
  });
});
