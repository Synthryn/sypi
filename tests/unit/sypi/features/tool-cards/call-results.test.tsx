import { afterEach, describe, expect, it } from "vitest";
import { configWith } from "../testing.tsx";
import { mount, rowWith, unmountCards } from "./harness.tsx";

afterEach(unmountCards);

const waited = (timedOut: boolean) =>
  JSON.stringify({
    timedOut,
    unknown: [],
    jobs: [
      {
        jobId: "j1",
        command: "pnpm run build",
        status: "exited",
        exitCode: 0,
        signal: null,
        elapsedMs: 6000,
        outputBytes: 20,
        tail: "build step 1\nbuild done\n",
      },
      {
        jobId: "j2",
        command: "pnpm test --watch",
        status: "running",
        exitCode: null,
        signal: null,
        elapsedMs: 3000,
        outputBytes: 5,
        tail: "watching\n",
      },
    ],
  });

const asked = (answer: object) =>
  JSON.stringify({
    outcome: "answered",
    question: "Which checks?",
    selected: [],
    text: "",
    ...answer,
  });

const job = (status: string, exitCode: number | null) => ({
  type: "job.updated" as const,
  sessionId: "s1",
  seq: 100,
  job: {
    id: "job-1",
    callId: "tool-sub-call-1",
    label: "pnpm run build",
    status: status as "running",
    startedAt: 0,
    endedAt: null,
    exitCode,
    signal: null,
    outputBytes: 0,
    tail: "",
  },
});

describe("wait card", () => {
  it("lists each job it waited for with its state, command and newest output", async () => {
    const m = await mount([
      {
        id: "w1",
        name: "wait",
        input: JSON.stringify({ jobs: [] }),
        output: waited(false),
        ok: true,
      },
    ]);
    const frame = m.view.frame();
    expect(rowWith(frame, "wait")).toContain("2 jobs");
    expect(rowWith(frame, "pnpm run build")).toContain("exit 0");
    expect(frame).toContain("build done");
    expect(rowWith(frame, "pnpm test --watch")).toContain("running");
    expect(frame).not.toContain("timed out");
  });

  it("says when the wait gave up, and its wording is a setting", async () => {
    const m = await mount([
      { id: "w1", name: "wait", input: "{}", output: waited(true), ok: true },
    ]);
    expect(rowWith(m.view.frame(), "wait")).toContain("2 jobs \u00b7 timed out");
    m.config.set(configWith({ tools: { waitMany: "{n} watched", waitTimedOut: "gave up" } }));
    await m.settle();
    expect(rowWith(m.view.frame(), "wait")).toContain("2 watched \u00b7 gave up");
  });

  it("shows it is waiting while no result has come", async () => {
    const m = await mount([{ id: "w1", name: "wait", input: "{}" }]);
    expect(m.view.frame()).toContain("waiting for jobs");
  });
});

describe("ask card", () => {
  it("shows the question with the chosen options and the typed answer as chips", async () => {
    const m = await mount([
      {
        id: "a1",
        name: "ask",
        input: JSON.stringify({ question: "Which checks?", mode: "multiple" }),
        output: asked({ selected: ["Lint", "Types"], text: "and a smoke run" }),
        ok: true,
      },
    ]);
    const frame = m.view.frame();
    expect(frame).toContain("Which checks?");
    const chips = rowWith(frame, "Lint");
    expect(chips).toContain("Types");
    expect(frame).toContain("and a smoke run");
  });

  it("says a question was skipped or timed out, in words that are settings", async () => {
    const m = await mount([
      { id: "a1", name: "ask", input: "{}", output: asked({ outcome: "skipped" }), ok: true },
      {
        id: "a2",
        name: "ask",
        input: "{}",
        output: asked({ outcome: "timed-out", selected: ["pnpm"] }),
        ok: true,
      },
    ]);
    const frame = m.view.frame();
    expect(frame).toContain("skipped");
    expect(rowWith(frame, "pnpm")).toContain("timed out");
    m.config.set(configWith({ tools: { askSkipped: "passed" } }));
    await m.settle();
    expect(m.view.frame()).toContain("passed");
    expect(m.view.frame()).not.toContain("skipped");
  });

  it("waits visibly for an answer", async () => {
    const m = await mount([
      { id: "a1", name: "ask", input: JSON.stringify({ question: "Which?" }) },
    ]);
    expect(m.view.frame()).toContain("waiting for an answer");
  });
});

describe("background command card", () => {
  it("links the call to the job it started, a saved call by the id its result names", async () => {
    const m = await mount([
      {
        id: "tool-sub-call-1",
        name: "command",
        input: JSON.stringify({ executable: "pnpm", argv: ["run", "build"], cwd: "." }),
        output: "Started in the background as job job-1.",
        ok: true,
      },
    ]);
    m.emit(job("running", null));
    await m.settle();
    expect(rowWith(m.view.frame(), "job-1")).toContain("running");
  });

  it("is a plain command card when the command ran in the foreground", async () => {
    const m = await mount([
      {
        id: "c1",
        name: "command",
        input: JSON.stringify({ executable: "ls", argv: [], cwd: "." }),
        output: "a.txt\n",
        ok: true,
      },
    ]);
    m.emit(job("running", null));
    await m.settle();
    expect(m.view.frame()).not.toContain("job-1");
  });
});
