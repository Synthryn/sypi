import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { app, cleanup, MAKEFILE, project } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

// The stop grace and the task timeout pass only when a test advances them.
beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }));
afterEach(() => vi.useRealTimers());
afterEach(cleanup);
const live: (() => void)[] = [];
afterEach(() => live.splice(0).forEach((stop) => stop()));

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
type Result = Record<string, unknown>;
/** The runner's default wait between SIGTERM and SIGKILL. */
const GRACE_MS = 2000;

/** A project whose `daemon` task starts a child that ignores the stop signal and writes its pid. */
function boxed(config: unknown = null) {
  const root = project({ Makefile: `${MAKEFILE}daemon:\nquiet:\n` });
  const box = app(root, config);
  live.push(() => box.consumer.jobs.shutdown());
  const reports: { jobId: string; status?: string; append?: string }[] = [];
  box.consumer.attachHost((report) => void reports.push(report));
  let serial = 0;
  const as = (session: string) => ({
    call: (tool: string, input: unknown) =>
      box.call(tool, input, 60000, undefined, session) as Promise<Result>,
    /** Starts the daemon task (or `quiet`, whose child holds no pipe); `pid` is its stubborn child once it is up. */
    async daemon(name = "daemon") {
      const file = join(root, `child-${++serial}.pid`);
      const result = (await box.call(
        "tasks.run",
        { name, args: [file], background: true },
        60000,
        undefined,
        session,
      )) as Result;
      const pid = async () => {
        await eventually(() => expect(readFileSync(file, "utf8").endsWith("\n")).toBe(true));
        return Number(readFileSync(file, "utf8"));
      };
      return { job: result["job"] as string, pid };
    },
  });
  const status = (id: string) => box.consumer.jobs.get(id)?.status;
  return { ...box, reports, as, status };
}

describe("services", () => {
  it("a task named a service is listed, read and attached by a new session, and stopping it reaps what it started", async () => {
    const box = boxed();
    const one = box.as("one");
    const two = box.as("two");
    const { job, pid } = await one.daemon();
    const child = await pid();
    expect(await one.call("tasks.service", { action: "name", job, name: "dev" })).toMatchObject({
      refused: false,
      status: "running",
    });

    const listed = await two.call("tasks.services", {});
    expect(listed["rows"]).toEqual([
      ["dev", "daemon", job, expect.stringMatching(/^running/), "another session"],
    ]);
    // The pid file is written before the task prints, so wait for the line to arrive.
    // Output reaches the tray on the reporter's batching timer.
    const reported = (id: string) =>
      eventually(() => {
        vi.advanceTimersByTime(100);
        expect(box.reports.some((r) => r.jobId === id && r.append?.includes("daemon up"))).toBe(
          true,
        );
      });
    await reported(job);
    // Reading output without waitSeconds still sets a 0 ms wait.
    const reading = two.call("tasks.output", { job: "dev" });
    let read = false;
    void reading.then(() => (read = true));
    await eventually(() => {
      vi.advanceTimersByTime(1);
      expect(read).toBe(true);
    });
    const output = await reading;
    expect(output).toMatchObject({ status: "running", refused: false });
    expect(output["stdout"]).toContain("daemon up");

    // Attaching shows it in session two's tray, beginning with the output so far, and only once.
    const registered = () => box.effects.filter((effect) => effect["kind"] === "job.register");
    expect(registered()).toHaveLength(1);
    await two.call("tasks.service", { action: "attach", job: "dev" });
    await two.call("tasks.service", { action: "attach", job: "dev" });
    expect(registered()).toHaveLength(2);
    expect(registered()[1]).toMatchObject({ jobId: `${job}~1`, stoppable: true });
    await reported(`${job}~1`);

    // Stopped from the other session: the task and the child that ignored the stop are gone.
    expect(alive(child)).toBe(true);
    const stop = vi.spyOn(box.consumer.jobs, "stop");
    const stopping = two.call("tasks.stop", { job: "dev" });
    await eventually(() => expect(stop.mock.calls.length > 0).toBe(true));
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    expect(await stopping).toMatchObject({ status: "stopped" });
    await eventually(() => expect(!alive(child)).toBe(true));
    await eventually(() => {
      vi.advanceTimersByTime(100);
      expect(box.reports.some((r) => r.jobId === `${job}~1` && r.status === "cancelled")).toBe(
        true,
      );
    });
  });

  it("a task that is not a service ends with its session and cannot be reached from another; the service stays", async () => {
    const box = boxed();
    const one = box.as("one");
    await box.session("session.attached", "one");
    const plain = await one.daemon();
    const plainChild = await plain.pid();
    const kept = await one.daemon();
    await one.call("tasks.service", { action: "name", job: kept.job, name: "keeper" });
    expect(await box.as("two").call("tasks.output", { job: plain.job })).toMatchObject({
      refused: true,
    });
    await box.session("session.detached", "one");
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    await eventually(() => expect(box.status(plain.job) === "stopped").toBe(true));
    await eventually(() => expect(!alive(plainChild)).toBe(true));
    expect(box.status(kept.job)).toBe("running");
    expect(alive(await kept.pid())).toBe(true);
  });

  it("a session keeps its tasks until its last client leaves, and endWithSession off keeps them for good", async () => {
    const box = boxed();
    await box.session("session.attached", "one");
    await box.session("session.attached", "one");
    const { job, pid } = await box.as("one").daemon();
    const child = await pid();
    await box.session("session.detached", "one");
    expect(box.status(job)).toBe("running");
    await box.session("session.detached", "one");
    await vi.advanceTimersByTimeAsync(GRACE_MS);
    await eventually(() => expect(box.status(job) === "stopped").toBe(true));
    await eventually(() => expect(!alive(child)).toBe(true));

    const keep = boxed({ endWithSession: false });
    await keep.session("session.attached", "one");
    const task = await keep.as("one").daemon();
    await keep.session("session.detached", "one");
    expect(keep.status(task.job)).toBe("running");
  });

  it("restart stops a service and starts it again under its name", async () => {
    const box = boxed();
    const { job, pid } = await box.as("one").daemon("quiet");
    const child = await pid();
    await box.as("one").call("tasks.service", { action: "name", job, name: "dev" });
    const again = await box.as("two").call("tasks.service", { action: "restart", job: "dev" });
    expect(again).toMatchObject({ status: "running", refused: false });
    expect(again["job"]).not.toBe(job);
    // The grace timer never fires here, so only the restart itself can have killed the stubborn child.
    await eventually(() => expect(!alive(child)).toBe(true));
    const rows = (await box.as("two").call("tasks.services", {}))["rows"] as string[][];
    expect(rows.map((row) => [row[0], row[2]])).toEqual([["dev", again["job"]]]);
  });

  it("shutdown kills the group of a job stopped just before it, which the grace timer would no longer reach", async () => {
    const box = boxed();
    const { job, pid } = await box.as("one").daemon("quiet");
    const child = await pid();
    box.consumer.jobs.stop(job);
    await box.consumer.jobs.wait(job, 60_000);
    expect(box.status(job)).toBe("stopped");
    expect(alive(child)).toBe(true);
    box.consumer.jobs.shutdown();
    await eventually(() => expect(!alive(child)).toBe(true));
  });

  it("refuses naming when services are off, over the limit, badly named or already taken; a plain job is not attachable", async () => {
    const off = boxed({ services: false });
    const lone = await off.as("one").daemon();
    expect(
      await off.as("one").call("tasks.service", { action: "name", job: lone.job, name: "dev" }),
    ).toMatchObject({ refused: true });

    const box = boxed({ maxServices: 1 });
    const one = box.as("one");
    const [a, b] = [await one.daemon(), await one.daemon()];
    const name = (job: string, serviceName: string) =>
      one.call("tasks.service", { action: "name", job, name: serviceName });
    expect(await name(b.job, "t7")).toMatchObject({ refused: true });
    expect(await name(a.job, "a")).toMatchObject({ refused: false });
    expect(await name(b.job, "b")).toMatchObject({ refused: true });
    expect(await one.call("tasks.service", { action: "attach", job: b.job })).toMatchObject({
      refused: true,
    });
    expect(await one.call("tasks.service", { action: "attach", job: "a" })).toMatchObject({
      refused: false,
    });
  });

  it("a service has no timeout; a plain task times out and its children go with it", async () => {
    const box = boxed({ timeoutSeconds: 1 });
    const one = box.as("one");
    const plain = await one.daemon();
    const plainChild = await plain.pid();
    const service = await one.daemon();
    await one.call("tasks.service", { action: "name", job: service.job, name: "dev" });
    await vi.advanceTimersByTimeAsync(1000 + GRACE_MS);
    await eventually(() => expect(box.status(plain.job) === "timed_out").toBe(true));
    await eventually(() => expect(!alive(plainChild)).toBe(true));
    expect(box.status(service.job)).toBe("running");
  });
});
