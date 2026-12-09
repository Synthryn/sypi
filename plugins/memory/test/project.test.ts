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
const settle = (host: FakeHost, runId = "run", remainingMs?: number) =>
  host.observe("run.settled", scope("session", runId), { outcome: "completed" }, remainingMs);
const request = (host: FakeHost) =>
  host.hook({
    phase: "model.before_request",
    scope: scope(),
    run: { kind: "root" },
    instructions: ["base"],
    messages: [],
  });
const writesOf = (h: FakeHost) => h.effects.filter((e) => e.kind === "workspace.write");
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
  await settle(host, "run", 120_000);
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

it("a refused or too-short write leaves the playbook offerable; an approved one is recorded once", async () => {
  const state = new Map();
  const refuseWrites = { value: true };
  const options = {
    config: { ...on, projectPlaybooks: true },
    sessions: SESSIONS,
    background: answer,
    state,
    refuseWrites,
  };
  // Too little time to approve: nothing is asked of the person, the draft is kept.
  const short = fakeHost(options);
  await settle(short, "run", 30_000);
  expect(writesOf(short)).toHaveLength(0);
  // Refused by the person: still offerable.
  const refused = fakeHost(options);
  await settle(refused, "run", 120_000);
  expect(writesOf(refused)).toHaveLength(1);
  // Approved: written, recorded, never offered again.
  refuseWrites.value = false;
  const approved = fakeHost(options);
  await settle(approved, "run", 120_000);
  expect(writesOf(approved)).toHaveLength(1);
  const later = fakeHost(options);
  await settle(later, "run", 120_000);
  expect(writesOf(later)).toHaveLength(0);
  const stored = state.get(projectKey("/work/a"))?.value as { playbooks: string[] };
  expect(stored.playbooks).toEqual(["ship-it"]);
});

it("a description with a backslash path and quote yields valid frontmatter", async () => {
  const host = fakeHost({
    config: { ...on, projectPlaybooks: true },
    sessions: SESSIONS,
    background: (p) =>
      p.startsWith("Below are notes")
        ? 'NAME: Win Build\nDESCRIPTION: Build in C:\\path\\x with "quotes"\nSTEPS:\n1. go'
        : answer(p),
  });
  await settle(host, "run", 120_000);
  const text = (host.effects.find((e) => e.kind === "workspace.write") as { newText: string })
    .newText;
  const line = /^description: (.*)$/mu.exec(text)?.[1] ?? "";
  expect(JSON.parse(line)).toBe('Build in C:\\path\\x with "quotes"');
});
