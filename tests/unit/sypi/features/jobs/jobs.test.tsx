import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ControlResult,
  RuntimeControl,
} from "../../../../../apps/sypi/src/runtime/control.ts";
import type { JobOutputResult } from "../../../../../apps/sypi/src/runtime/job-control.ts";
import type { JobEntity } from "../../../../../apps/sypi/src/state/entities.ts";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { configWith, mountFeature } from "../testing.tsx";
import { jobsFeature } from "../../../../../apps/sypi/src/features/jobs/index.tsx";

const SESSION = "s1";
const NOW = Date.parse("2026-11-26T12:00:00Z");

class FakeControl implements RuntimeControl {
  readonly cancelled: string[] = [];
  readonly reads: [string, number, number][] = [];
  cancelResult: ControlResult = { ok: true };
  /** What the runtime holds of each job's output. */
  readonly outputs = new Map<string, string>();
  send(): Promise<ControlResult> {
    return Promise.resolve({ ok: true });
  }
  shell(): Promise<ControlResult> {
    return Promise.resolve({ ok: false, reason: "not under test" });
  }
  stop(): Promise<ControlResult> {
    return Promise.resolve({ ok: true });
  }
  approve(): Promise<ControlResult> {
    return Promise.resolve({ ok: true });
  }
  cancelJob(jobId: string): Promise<ControlResult> {
    this.cancelled.push(jobId);
    return Promise.resolve(this.cancelResult);
  }
  jobOutput(jobId: string, offset: number, limit: number): Promise<JobOutputResult> {
    this.reads.push([jobId, offset, limit]);
    const text = this.outputs.get(jobId);
    if (text === undefined) return Promise.resolve({ ok: false, reason: "that job is gone" });
    const bytes = Buffer.from(text);
    const slice = bytes.subarray(offset, offset + limit);
    return Promise.resolve({
      ok: true,
      range: {
        offset,
        nextOffset: offset + slice.length,
        end: bytes.length,
        text: slice.toString("utf8"),
        done: false,
      },
    });
  }
}

const job = (over: Partial<Omit<JobEntity, "sessionId">> = {}): Omit<JobEntity, "sessionId"> => ({
  id: "job-1",
  callId: "call-1",
  label: "pnpm run build",
  status: "running",
  startedAt: NOW - 65_000,
  endedAt: null,
  exitCode: null,
  signal: null,
  outputBytes: 0,
  tail: "",
  ...over,
});

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;

async function mount(settings: Record<string, Record<string, unknown>> = {}) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  const control = new FakeControl();
  mounted = await mountFeature(
    jobsFeature({ control }),
    ["sidebar.right", "session.dock", "statusline"],
    {
      settings,
      columns: 120,
    },
  );
  statusline.install({ ...mounted });
  let seq = 0;
  mounted.emit({ type: "session.opened", sessionId: SESSION, seq: ++seq, title: "Work" });
  mounted.client.switchSession(SESSION);
  const report = async (...jobs: Omit<JobEntity, "sessionId">[]) => {
    for (const entry of jobs) {
      mounted?.emit({ type: "job.updated", sessionId: SESSION, seq: ++seq, job: entry });
    }
    await mounted?.settle();
  };
  return {
    ...mounted,
    control,
    report,
    frame: () => mounted?.view.frame() ?? "",
  };
}

afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
  vi.useRealTimers();
});

describe("jobs tray", () => {
  it("takes no room until a job exists, then lists command, running time, status and the newest output", async () => {
    const t = await mount();
    expect(t.frame()).not.toContain("Jobs");
    expect(t.slots.resolve("sidebar.right")).toHaveLength(0);
    await t.report(job({ outputBytes: 30, tail: "compiling a\ncompiling b\ncompiling c\n" }));
    expect(t.slots.resolve("sidebar.right")).toHaveLength(1);
    for (const text of ["pnpm run build", "1m05s", "Cancel", "compiling c"]) {
      expect(t.frame()).toContain(text);
    }
    // The preview is the newest two lines (jobs.tailLines), not the whole tail.
    expect(t.frame()).not.toContain("compiling a");
    expect(t.frame()).toMatch(/\u25c6\s+pnpm run build/u);
  });

  it("shows how a job ended: exit chip for success and failure, cancelled and timed out", async () => {
    const t = await mount();
    const ended = { endedAt: NOW - 5_000 };
    await t.report(
      job({ id: "a", label: "job-a", status: "exited", exitCode: 0, ...ended }),
      job({ id: "b", label: "job-b", status: "exited", exitCode: 3, ...ended }),
      job({ id: "c", label: "job-c", status: "cancelled", ...ended }),
      job({ id: "d", label: "job-d", status: "timed_out", ...ended }),
    );
    for (const text of ["exit 0", "exit 3", "cancelled", "timed out"]) {
      expect(t.frame()).toContain(text);
    }
    expect(t.frame()).toMatch(/\u25cf\s+job-a/u);
    expect(t.frame()).toMatch(/\u2715\s+job-b/u);
    // A finished job's time is where it stopped, not a running clock.
    expect(t.frame()).toContain("1m00s");
  });

  it("lists running jobs first and at most maxRows, summarising the rest", async () => {
    const t = await mount({ jobs: { maxRows: 2 } });
    const ended = { status: "exited", exitCode: 0, endedAt: NOW - 1_000 } as const;
    await t.report(
      job({ id: "a", label: "old-finished", ...ended }),
      job({ id: "b", label: "second-run" }),
      job({ id: "c", label: "third-run" }),
    );
    expect(t.frame()).toContain("second-run");
    expect(t.frame()).toContain("third-run");
    expect(t.frame()).not.toContain("old-finished");
    expect(t.frame()).toContain("+1");
  });

  it("a late report of a running job never undoes its ending", async () => {
    const t = await mount();
    await t.report(job({ status: "exited", exitCode: 0, endedAt: NOW - 1_000 }));
    await t.report(job({ outputBytes: 9 }));
    expect(t.frame()).toContain("exit 0");
  });

  it("drops a finished job after the configured time", async () => {
    const t = await mount({ jobs: { hideFinishedSeconds: 60 } });
    await t.report(job({ label: "stale", status: "exited", exitCode: 0, endedAt: NOW - 120_000 }));
    expect(t.frame()).not.toContain("stale");
    t.config.set(configWith({ jobs: { hideFinishedSeconds: 0 } }));
    await t.settle();
    expect(t.frame()).toContain("stale");
  });

  it("glyphs, chips, colours of text and which facts show come from settings", async () => {
    const t = await mount({
      jobs: { glyphRunning: "RUN", chipDone: "ok {code}" },
    });
    await t.report(
      job({ tail: "hello\n", outputBytes: 6 }),
      job({ id: "b", label: "job-b", status: "exited", exitCode: 0, endedAt: NOW - 1_000 }),
    );
    expect(t.frame()).toMatch(/RUN\s+pnpm run build/u);
    expect(t.frame()).toContain("ok 0");
    t.config.set(configWith({ jobs: { showTail: false, showElapsed: false } }));
    await t.settle();
    expect(t.frame()).not.toContain("hello");
    expect(t.frame()).not.toContain("1m05s");
    t.config.set(configWith({ jobs: { enabled: false } }));
    await t.settle();
    expect(t.frame()).not.toContain("pnpm run build");
  });

  it("Cancel stops that job only and shows a refusal", async () => {
    const t = await mount();
    await t.report(
      job({ id: "a", label: "first" }),
      job({ id: "b", label: "done-one", status: "exited", exitCode: 0, endedAt: NOW - 1_000 }),
    );
    // Only the running job has a button, and it names that job.
    await t.view.user.press(t.view.getByRole("button", { name: "Cancel" }));
    await t.settle();
    expect(t.control.cancelled).toEqual(["a"]);
    t.control.cancelResult = { ok: false, reason: "that job is not running" };
    await t.view.user.press(t.view.getByRole("button", { name: "Cancel" }));
    await t.settle();
    expect(t.control.cancelled).toEqual(["a", "a"]);
    expect(t.frame()).toContain("that job is not running");
  });

  it("offers no Cancel for a finished job", async () => {
    const t = await mount();
    await t.report(job({ status: "exited", exitCode: 0, endedAt: NOW - 1_000 }));
    expect(t.frame()).not.toContain("Cancel");
    expect((await t.actions.run("jobs.cancel")).ok).toBe(false);
    expect(t.control.cancelled).toEqual([]);
  });
});

describe("jobs status segment", () => {
  it("counts running jobs, follows its format and hides when none run", async () => {
    const t = await mount();
    expect(t.frame()).not.toContain("jobs ");
    await t.report(job({ id: "a" }), job({ id: "b" }));
    expect(t.frame()).toContain("jobs 2");
    await t.report(job({ id: "a", status: "exited", exitCode: 0, endedAt: NOW, outputBytes: 1 }));
    expect(t.frame()).toContain("jobs 1");
    t.config.set(configWith({ jobs: { segmentFormat: "{running} of {total} busy" } }));
    await t.settle();
    expect(t.frame()).toContain("1 of 2 busy");
    await t.report(job({ id: "b", status: "exited", exitCode: 0, endedAt: NOW, outputBytes: 1 }));
    expect(t.frame()).not.toContain("busy");
    t.config.set(configWith({ jobs: { segmentWhenIdle: true } }));
    await t.settle();
    expect(t.frame()).toContain("jobs 0");
  });
});

describe("jobs status segment across sessions", () => {
  it("counts the workspace's jobs on a session that started none", async () => {
    const t = await mount();
    t.client.setJobs([{ ...job({ id: "elsewhere" }), sessionId: "other" }]);
    t.client.switchSession("fresh");
    await t.settle();
    expect(t.frame()).toContain("jobs 1");
    t.client.setJobs([
      {
        ...job({ id: "elsewhere", status: "exited", exitCode: 0, endedAt: NOW }),
        sessionId: "other",
      },
    ]);
    await t.settle();
    expect(t.frame()).not.toContain("jobs ");
  });
});

describe("job viewer", () => {
  it("opens from the tray, loads the newest output and follows new output as the job writes", async () => {
    const t = await mount();
    t.control.outputs.set("job-1", "step 1\nstep 2\n");
    await t.report(job({ outputBytes: 14 }));
    await t.view.user.press(t.view.getByText(/pnpm run build/u));
    await t.settle();
    expect(t.frame()).toContain("Job");
    expect(t.frame()).toContain("step 2");
    expect(t.control.reads[0]).toEqual(["job-1", 0, 16384]);
    t.control.outputs.set("job-1", "step 1\nstep 2\nstep 3\n");
    await t.report(job({ outputBytes: 21 }));
    expect(t.frame()).toContain("step 3");
    await t.view.user.press(t.view.getByRole("button", { name: "Close" }));
    await t.settle();
    expect(t.frame()).not.toContain("step 3");
  });

  it("loads only the newest bytes of a long output and says earlier output is not shown", async () => {
    const t = await mount({ jobs: { viewBytes: 1024 } });
    t.control.outputs.set("job-1", `${"x".repeat(3000)}\nlast line\n`);
    await t.report(job({ outputBytes: 3011 }));
    await t.actions.run("jobs.open");
    await t.settle();
    expect(t.control.reads[0]).toEqual(["job-1", 3011 - 1024, 1024]);
    expect(t.frame()).toContain("last line");
    expect(t.frame()).toContain("earlier output not shown");
  });

  it("shows only the configured number of newest lines", async () => {
    const t = await mount({ jobs: { viewMaxRows: 3 } });
    const lines = Array.from({ length: 8 }, (_, i) => `row-${i}\n`).join("");
    t.control.outputs.set("job-1", lines);
    await t.report(job({ outputBytes: lines.length }));
    await t.actions.run("jobs.open");
    await t.settle();
    expect(t.frame()).toContain("row-7");
    expect(t.frame()).toContain("row-5");
    expect(t.frame()).not.toContain("row-4");
  });

  it("opens by position or word and refuses an unknown job", async () => {
    const t = await mount();
    t.control.outputs.set("job-1", "alpha\n");
    t.control.outputs.set("job-2", "beta\n");
    await t.report(
      job({ outputBytes: 6 }),
      job({ id: "job-2", label: "pnpm run lint", outputBytes: 5 }),
    );
    expect((await t.actions.run("jobs.open", "nothing-like-it")).ok).toBe(false);
    expect((await t.actions.run("jobs.open", "lint")).ok).toBe(true);
    await t.settle();
    expect(t.frame()).toContain("beta");
    expect((await t.actions.run("jobs.open", "1")).ok).toBe(true);
    await t.settle();
    expect(t.frame()).toContain("alpha");
    expect(t.frame()).not.toContain("beta");
  });

  it("names the reason when the runtime cannot return the output", async () => {
    const t = await mount();
    await t.report(job({ outputBytes: 4 }));
    await t.actions.run("jobs.open");
    await t.settle();
    expect(t.frame()).toContain("Output unavailable: that job is gone");
  });

  it("Cancel in the viewer stops the open job", async () => {
    const t = await mount();
    t.control.outputs.set("job-1", "a\n");
    await t.report(job({ outputBytes: 2 }));
    await t.actions.run("jobs.open");
    await t.settle();
    // The tray row's Cancel and the viewer's are two buttons; the action cancels the open job.
    expect((await t.actions.run("jobs.cancel")).ok).toBe(true);
    expect(t.control.cancelled).toEqual(["job-1"]);
  });
});
