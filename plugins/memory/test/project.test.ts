import { expect, it } from "vitest";
import { fakeHost, scope, type FakeHost } from "./fake-host.ts";
import { projectKey } from "../host/project.ts";

const SESSIONS = [
  { id: "past-a", turns: 2 },
  { id: "past-b", turns: 1 },
  { id: "session", turns: 3 },
];
const on = { projectSummary: true };
const answer = (prompt: string) =>
  prompt.startsWith("Merge")
    ? `Project uses pnpm. ${"Filler sentence about layout. ".repeat(20)}Deploy via make ship.`
    : prompt.startsWith("Below are notes")
      ? "NAME: Ship It\nDESCRIPTION: Deploy the app\nSTEPS:\n1. pnpm build\n2. make ship"
      : "Fact from the session.";
const settle = (host: FakeHost, runId = "run") =>
  host.observe("run.settled", scope("session", runId), { outcome: "completed" });
const request = (host: FakeHost) =>
  host.hook({
    phase: "model.before_request",
    scope: scope(),
    run: { kind: "root" },
    instructions: ["base"],
    messages: [],
  });
const prime = (host: FakeHost) => host.observe("session.opened", scope());
const instructionsOf = (outcome: Awaited<ReturnType<typeof request>>) =>
  outcome.status === "replaced" ? outcome.value.instructions : [];

it("two session facts consolidate into one summary that the next request carries, within budget", async () => {
  const state = new Map();
  const host = fakeHost({ config: on, sessions: SESSIONS, background: answer, state });
  await settle(host);
  expect(host.background.filter((p) => p.startsWith("Merge"))).toHaveLength(1);
  const stored = state.get(projectKey("/work/a"))?.value as { summary: string; facts: string[] };
  expect(stored.facts).toHaveLength(2);
  expect(stored.summary).toBe(
    `Project uses pnpm. ${"Filler sentence about layout. ".repeat(20)}Deploy via make ship.`,
  );
  // A restart over the same state primes the summary and injects it.
  const restarted = fakeHost({ config: on, state });
  await prime(restarted);
  const [base, block] = instructionsOf(await request(restarted));
  expect(base).toBe("base");
  expect(block).toContain("Deploy via make ship.");
  // A tight budget cuts it.
  restarted.config.value = { ...on, projectSummaryBudget: 50 };
  const [, cut] = instructionsOf(await request(restarted));
  expect(Buffer.byteLength(cut ?? "")).toBeLessThanOrEqual(200);
  expect(cut).not.toContain("Deploy via make ship.");
});

it("with the setting off nothing is read, asked, saved or injected", async () => {
  const state = new Map();
  const host = fakeHost({ sessions: SESSIONS, background: answer, state });
  await settle(host);
  expect(host.background).toEqual([]);
  expect(state.size).toBe(0);
  const seeded = fakeHost({ config: on, sessions: SESSIONS, background: answer, state: new Map() });
  await settle(seeded);
  const off = fakeHost({ state: seeded.state });
  await prime(off);
  expect((await request(off)).status).toBe("unchanged");
});

it("a project's summary is read back by that project and never by another", async () => {
  const state = new Map();
  await settle(fakeHost({ config: on, sessions: SESSIONS, background: answer, state }));
  const same = fakeHost({ config: on, state, workspace: "/work/a" });
  await prime(same);
  expect(instructionsOf(await request(same))[1]).toContain("Deploy via make ship.");
  const other = fakeHost({ config: on, state, workspace: "/work/b" });
  await prime(other);
  expect((await request(other)).status).toBe("unchanged");
  expect(projectKey("/work/a")).not.toBe(projectKey("/work/b"));
});

it("refreshes are debounced and each session is read once", async () => {
  const host = fakeHost({ config: on, sessions: SESSIONS, background: answer });
  await settle(host);
  const calls = host.background.length;
  await settle(host, "run-2");
  expect(host.background).toHaveLength(calls);
});

it("a playbook is written as an unselected skill file only when asked for, once", async () => {
  const state = new Map();
  const off = fakeHost({ config: on, sessions: SESSIONS, background: answer, state });
  await settle(off);
  expect(off.effects.some((e) => e.kind === "workspace.write")).toBe(false);
  const host = fakeHost({
    config: { ...on, projectPlaybooks: true },
    sessions: SESSIONS,
    background: answer,
    state: new Map(),
  });
  await settle(host);
  const writes = host.effects.filter((e) => e.kind === "workspace.write");
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    path: ".agents/skills/ship-it/SKILL.md",
    expectedDigest: null,
  });
  const text = (writes[0] as { newText: string }).newText;
  expect(text).toContain("name: ship-it");
  expect(text).toContain("2. make ship");
});
