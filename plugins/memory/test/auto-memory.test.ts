import { afterEach, expect, it, vi } from "vitest";
import { fakeHost, records, scope, type FakeHost } from "./fake-host.ts";

const said = (host: FakeHost, role: "user" | "assistant", text: string, runId = "run") =>
  host.observe("message.committed", scope("session", runId), { message: { role, text } });
const finish = (host: FakeHost, runId = "run", outcome = "completed") =>
  host.observe("run.settled", scope("session", runId), { outcome });
const turn = async (host: FakeHost, runId: string, user = "fix the bug", reply = "Fixed it.") => {
  await said(host, "user", user, runId);
  await said(host, "assistant", reply, runId);
  await finish(host, runId);
};
/** Pads the store to `count` saved notes without 100+ slow tool calls. */
async function fill(host: FakeHost, count: number) {
  await host.save("note-000", "x");
  const entry = host.state.get("memories") as { value: { records: { id: string }[] } };
  const [first] = entry.value.records;
  entry.value.records = Array.from({ length: count }, (_, i) => ({
    ...first,
    id: `note-${String(i).padStart(3, "0")}`,
  }));
}
const ids = (host: FakeHost) => (host.state.has("memories") ? records(host).map((r) => r.id) : []);

const request = (
  run: Record<string, unknown> = { kind: "root" },
  instructions = ["Be brief."],
) => ({
  phase: "model.before_request",
  scope: scope(),
  run,
  requestId: "q1",
  instructions,
});

afterEach(() => vi.useRealTimers());

it("auto-learn saves one lesson at run end and leaves the transcript and the retain note alone", async () => {
  const host = fakeHost({
    config: { autoLearn: true, reviewMined: false, autoRetain: true },
    background: "Use pnpm, not npm, in this repo.",
  });
  await said(host, "user", "fix the bug", "run-a");
  await said(host, "assistant", "Fixed it.", "run-a");
  expect(host.background).toHaveLength(0);
  await finish(host, "run-a");
  expect(host.background).toHaveLength(1);
  expect(host.background[0]).toContain("User: fix the bug");
  const kept = records(host);
  const lesson = kept.find((r) => r.id.startsWith("learn-"));
  expect(lesson?.text).toBe("Use pnpm, not npm, in this repo.");
  expect(lesson?.source.label).toBe("auto-learn");
  const note = kept.find((r) => r.id.startsWith("auto-"));
  expect(note?.text).toBe("Asked: fix the bug Done: Fixed it.");
  expect(kept).toHaveLength(2);
});

it("auto-learn stores nothing for none, a failed model, or a run that did not complete", async () => {
  const none = fakeHost({
    config: { autoLearn: true, reviewMined: false, autoRetain: false },
    background: "NONE",
  });
  await turn(none, "run-a");
  expect(none.background).toHaveLength(1);
  expect(ids(none)).toEqual([]);

  const down = fakeHost({
    config: { autoLearn: true, reviewMined: false, autoRetain: false },
    background: null,
  });
  await turn(down, "run-a");
  expect(ids(down)).toEqual([]);

  const stopped = fakeHost({
    config: { autoLearn: true, reviewMined: false, autoRetain: false },
    background: "A lesson.",
  });
  await said(stopped, "user", "hello", "run-a");
  await said(stopped, "assistant", "partial", "run-a");
  await finish(stopped, "run-a", "cancelled");
  expect(stopped.background).toHaveLength(0);
});

it("auto-learn treats any answer meaning none as nothing, paired with a real lesson", async () => {
  for (const answer of ["None", "NONE.", "No durable lesson.", " none \n"]) {
    const host = fakeHost({
      config: { autoLearn: true, reviewMined: false, autoRetain: false },
      background: answer,
    });
    await turn(host, "run-a");
    expect(host.background).toHaveLength(1);
    expect(ids(host)).toEqual([]);
  }
  const real = fakeHost({
    config: { autoLearn: true, reviewMined: false, autoRetain: false },
    background: "None of the tests use mocks.",
  });
  await turn(real, "run-a");
  expect(ids(real)).toHaveLength(1);
});

it("auto-learn learns only from the run that wrote the text, not from another run settling", async () => {
  const host = fakeHost({
    config: { autoLearn: true, reviewMined: false, autoRetain: false },
    background: "A lesson.",
  });
  await said(host, "user", "fix the bug", "root");
  await said(host, "assistant", "Fixed it.", "root");
  await finish(host, "child");
  expect(host.background).toHaveLength(0);
  await finish(host, "root");
  expect(host.background).toHaveLength(1);
  expect(ids(host)).toHaveLength(1);
});

it("auto-learn keeps 32 lessons by evicting the oldest, paired with under-cap keeping all", async () => {
  const host = fakeHost({
    config: { autoLearn: true, reviewMined: false, autoRetain: false },
    background: "A lesson.",
  });
  await host.save("note-keep", "mine");
  const entry = host.state.get("memories") as {
    value: { records: { id: string; writtenBy: { writtenAt?: number } }[] };
  };
  const [first] = entry.value.records;
  if (!first) throw new Error("no seed record");
  const lessons = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      ...first,
      id: `learn-old-${String(i).padStart(2, "0")}`,
      writtenBy: { ...first.writtenBy, writtenAt: 1000 + i },
    }));
  entry.value.records = [...lessons(31), first];
  await turn(host, "run-a");
  expect(ids(host)).toHaveLength(33);
  expect(ids(host)).toContain("learn-old-00");
  await turn(host, "run-b");
  const after = ids(host);
  expect(after.filter((id) => id.startsWith("learn-"))).toHaveLength(32);
  expect(after).not.toContain("learn-old-00");
  expect(after).toContain("learn-old-01");
  expect(after).toContain("note-keep");
});

it("auto-learn off makes no background call, and on it never alters requests", async () => {
  const off = fakeHost({ config: { autoRetain: false }, background: "A lesson." });
  await turn(off, "run-a");
  expect(off.background).toHaveLength(0);
  expect(ids(off)).toEqual([]);

  const host = fakeHost({
    config: { autoLearn: true, reviewMined: false, autoRetain: false },
    background: "A lesson.",
  });
  for (let i = 0; i < 3; i++) expect(await host.hook(request())).toEqual({ status: "unchanged" });
  expect(host.background).toHaveLength(0);
});

it("auto-retain saves one short note per finished turn when on, nothing when off", async () => {
  const off = fakeHost({ config: { autoRetain: false } });
  await turn(off, "run");
  expect(ids(off)).toEqual([]);

  const host = fakeHost({ config: { autoRetain: true } });
  await turn(host, "run-a", "fix the bug", "Fixed it. ".repeat(100));
  const [note] = records(host);
  expect(note?.id).toMatch(/^auto-/u);
  expect(note?.text).toContain("Asked: fix the bug");
  expect(note?.text.length).toBeLessThan(450);
  expect(note?.source.label).toBe("auto-retain");
});

it("auto-retain skips turns that did not complete or said nothing", async () => {
  const host = fakeHost({ config: { autoRetain: true } });
  await said(host, "user", "hello");
  await said(host, "assistant", "partial");
  await finish(host, "run-a", "cancelled");
  await said(host, "user", "hello");
  await finish(host, "run-b");
  expect(ids(host)).toEqual([]);
});

it("auto-retain keeps autoRetainMax notes by evicting the oldest automatic one, never a saved one", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const host = fakeHost({ config: { autoRetain: true, autoRetainMax: 2 } });
  await host.save("mine", "A note the user saved");
  for (const run of ["r1", "r2", "r3"]) {
    vi.setSystemTime(Date.now() + 1000);
    await turn(host, run, `task ${run}`);
  }
  const kept = records(host);
  expect(kept.map((r) => r.id)).toContain("mine");
  const autos = kept.filter((r) => r.id.startsWith("auto-"));
  expect(autos).toHaveLength(2);
  expect(autos.map((r) => r.text).join()).not.toContain("task r1");
  expect(autos.map((r) => r.text).join()).toContain("task r3");
});

it("auto-retain leaves a store full of saved notes alone", async () => {
  const host = fakeHost({ config: { autoRetain: true } });
  await fill(host, 128);
  await turn(host, "run");
  expect(records(host)).toHaveLength(128);
  expect(ids(host).some((id) => id.startsWith("auto-"))).toBe(false);
});

it("auto-retain makes room in a full store by removing an automatic note", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const host = fakeHost({ config: { autoRetain: true, autoRetainMax: 64 } });
  await fill(host, 127);
  await turn(host, "r1", "first task");
  vi.setSystemTime(Date.now() + 1000);
  await turn(host, "r2", "second task");
  const kept = records(host);
  expect(kept).toHaveLength(128);
  expect(kept.map((r) => r.text).join()).toContain("second task");
  expect(kept.map((r) => r.text).join()).not.toContain("first task");
});

it("auto-retain with autoRetainEvery saves one note per N finished turns naming each ask", async () => {
  const host = fakeHost({ config: { autoRetain: true, autoRetainEvery: 2 } });
  await turn(host, "run-a", "add the flag", "Added.");
  expect(ids(host)).toEqual([]);
  await turn(host, "run-b", "document it", "Documented.");
  expect(records(host).map((r) => r.text)).toEqual([
    "Asked: add the flag; document it Done: Documented.",
  ]);
  await turn(host, "run-c", "ship it", "Shipped.");
  expect(records(host)).toHaveLength(1);
});
