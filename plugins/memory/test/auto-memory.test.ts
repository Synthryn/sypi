import { expect, it } from "vitest";
import { fakeHost, records, scope, type FakeHost } from "./fake-host.ts";

const said = (host: FakeHost, role: "user" | "assistant", text: string) =>
  host.observe("message.committed", scope(), { message: { role, text } });
const finish = (host: FakeHost, runId = "run", outcome = "completed") =>
  host.observe("run.settled", scope("session", runId), { outcome });
const turn = async (host: FakeHost, runId: string, user = "fix the bug", reply = "Fixed it.") => {
  await said(host, "user", user);
  await said(host, "assistant", reply);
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

it("auto-learn saves one lesson at run end and leaves the transcript and the retain note alone", async () => {
  const host = fakeHost({
    config: { autoLearn: true, autoRetain: true },
    background: "Use pnpm, not npm, in this repo.",
  });
  await said(host, "user", "fix the bug");
  await said(host, "assistant", "Fixed it.");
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
  const none = fakeHost({ config: { autoLearn: true }, background: "NONE" });
  await turn(none, "run-a");
  expect(none.background).toHaveLength(1);
  expect(ids(none)).toEqual([]);

  const down = fakeHost({ config: { autoLearn: true }, background: null });
  await turn(down, "run-a");
  expect(ids(down)).toEqual([]);

  const stopped = fakeHost({ config: { autoLearn: true }, background: "A lesson." });
  await said(stopped, "user", "hello");
  await said(stopped, "assistant", "partial");
  await finish(stopped, "run-a", "cancelled");
  expect(stopped.background).toHaveLength(0);
});

it("auto-learn off makes no background call, and on it never alters requests or continues the run", async () => {
  const off = fakeHost({ background: "A lesson." });
  await turn(off, "run-a");
  expect(off.background).toHaveLength(0);
  expect(ids(off)).toEqual([]);

  const host = fakeHost({ config: { autoLearn: true }, background: "A lesson." });
  for (let i = 0; i < 3; i++) expect(await host.hook(request())).toEqual({ status: "unchanged" });
  expect(host.background).toHaveLength(0);
  expect("settle" in host).toBe(false);
});

it("auto-retain saves one short note per finished turn when on, nothing when off", async () => {
  const off = fakeHost();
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
  const host = fakeHost({ config: { autoRetain: true, autoRetainMax: 2 } });
  await host.save("mine", "A note the user saved");
  for (const run of ["r1", "r2", "r3"]) {
    await new Promise((resolve) => setTimeout(resolve, 2));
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
  const host = fakeHost({ config: { autoRetain: true, autoRetainMax: 64 } });
  await fill(host, 127);
  await turn(host, "r1", "first task");
  await new Promise((resolve) => setTimeout(resolve, 2));
  await turn(host, "r2", "second task");
  const kept = records(host);
  expect(kept).toHaveLength(128);
  expect(kept.map((r) => r.text).join()).toContain("second task");
  expect(kept.map((r) => r.text).join()).not.toContain("first task");
});
