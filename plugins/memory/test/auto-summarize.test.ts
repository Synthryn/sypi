import { expect, it } from "vitest";
import { fakeHost, records, scope, type FakeHost } from "./fake-host.ts";

const SESSIONS = [
  { id: "past-a", turns: 2 },
  { id: "past-b", turns: 1 },
  { id: "past-c", turns: 1 },
  { id: "empty", turns: 0 },
  { id: "session", turns: 3 },
];
const settle = (host: FakeHost, runId = "run") =>
  host.observe("run.settled", scope("session", runId), { outcome: "completed" });
const ids = (host: FakeHost) => (host.state.has("memories") ? records(host).map((r) => r.id) : []);
const reads = (host: FakeHost) =>
  host.effects.filter((e) => e.kind === "session.read" && e.sessionId !== undefined);

it("autoSummarize off reads no session and saves nothing", async () => {
  const host = fakeHost({ sessions: SESSIONS, background: "A preference." });
  await settle(host);
  expect(host.effects.some((e) => e.kind === "session.read")).toBe(false);
  expect(host.background).toEqual([]);
  expect(ids(host)).toEqual([]);
});

it("autoSummarize on saves one memory per unsummarized past session with its provenance, never the open or empty ones", async () => {
  const host = fakeHost({
    config: { autoSummarize: true },
    sessions: SESSIONS,
    background: "The user prefers tabs.",
  });
  await settle(host);
  expect(ids(host)).toEqual(["session-past-a", "session-past-b", "session-past-c"]);
  const [first] = records(host);
  expect(first?.text).toBe("The user prefers tabs.");
  expect(first?.source.label).toBe("auto-summarize: session past-a");
  expect(host.background).toHaveLength(3);
  expect(host.background[0]).toContain("User: past-a");
  const asked = host.effects.find((e) => e.kind === "model.background");
  expect(asked).toMatchObject({ role: "memory" });
});

it("autoSummarize summarizes a session once: a second pass (a restart over the same state) does nothing", async () => {
  const first = fakeHost({
    config: { autoSummarize: true },
    sessions: SESSIONS,
    background: "A fact.",
  });
  await settle(first);
  const restarted = fakeHost({
    config: { autoSummarize: true },
    sessions: SESSIONS,
    background: "A fact.",
    state: first.state,
  });
  await settle(restarted);
  expect(restarted.background).toEqual([]);
  expect(reads(restarted)).toEqual([]);
  expect(ids(restarted)).toHaveLength(3);
  // The same process does not start a second pass on the next finished run either.
  await settle(first, "run-2");
  expect(first.background).toHaveLength(3);
});

it("an observer with too little time for one model call neither lists sessions nor tries again this start", async () => {
  const host = fakeHost({ config: { autoSummarize: true }, sessions: SESSIONS, background: "A." });
  await host.observe("run.settled", scope("session", "run"), { outcome: "completed" }, 10_000);
  expect(host.effects.some((e) => e.kind === "session.read")).toBe(false);
  await settle(host, "run-2");
  expect(host.effects.some((e) => e.kind === "session.read")).toBe(false);
  expect(host.background).toEqual([]);
});

it("autoSummarizeMax bounds one start, and the rest wait for the next", async () => {
  const state = new Map();
  const host = fakeHost({
    config: { autoSummarize: true, autoSummarizeMax: 2 },
    sessions: SESSIONS,
    background: "A fact.",
    state,
  });
  await settle(host);
  expect(ids(host)).toEqual(["session-past-a", "session-past-b"]);
  const next = fakeHost({
    config: { autoSummarize: true, autoSummarizeMax: 2 },
    sessions: SESSIONS,
    background: "A fact.",
    state,
  });
  await settle(next);
  expect(ids(next)).toEqual(["session-past-a", "session-past-b", "session-past-c"]);
});

it("a model that answers NONE saves nothing but the session is not asked about again", async () => {
  const state = new Map();
  const host = fakeHost({
    config: { autoSummarize: true },
    sessions: SESSIONS,
    background: "NONE",
    state,
  });
  await settle(host);
  expect(ids(host)).toEqual([]);
  const next = fakeHost({
    config: { autoSummarize: true },
    sessions: SESSIONS,
    background: "A fact.",
    state,
  });
  await settle(next);
  expect(next.background).toEqual([]);
});

it("a missing model or capability ends the pass quietly and marks nothing", async () => {
  const state = new Map();
  const noModel = fakeHost({ config: { autoSummarize: true }, sessions: SESSIONS, state });
  await settle(noModel);
  expect(ids(noModel)).toEqual([]);
  expect(state.has("summarized-sessions")).toBe(false);
  const ungranted = fakeHost({ config: { autoSummarize: true }, background: "x" });
  await settle(ungranted);
  expect(ungranted.background).toEqual([]);
  // Once the model is available a later start summarizes them.
  const ok = fakeHost({
    config: { autoSummarize: true },
    sessions: SESSIONS,
    background: "A.",
    state,
  });
  await settle(ok);
  expect(ids(ok)).toHaveLength(3);
});
