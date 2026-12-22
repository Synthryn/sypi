import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { rank, tokenize } from "../host/rank.ts";
import { fakeHost, type FakeHost, type Parsed } from "./fake-host.ts";

const DAY = 86_400_000;
const START = Date.parse("2026-01-01T00:00:00Z");
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});
afterEach(() => vi.useRealTimers());

interface Hit {
  id: string;
  score: number;
  recency: number;
  pinned: boolean;
}
/** The recall tool's result list; the tests assert each field they read. */
const hits = (recalled: Parsed) => recalled["results"] as Hit[];
const ids = (recalled: Parsed) => hits(recalled).map(({ id }) => id);
const searched = async (host: FakeHost) =>
  JSON.stringify(await host.call("memory.search", { query: "database port", limit: 8 }));
const age = (days: number) => vi.setSystemTime(START + days * DAY);

it("tokenizes words, folds plurals and drops filler", () => {
  expect(tokenize("The Memories of users' databases, v2!")).toEqual([
    "memory",
    "user",
    "database",
    "v2",
  ]);
});

it("recall returns the best match first with scores and provenance, and skips non-matches", async () => {
  const host = fakeHost();
  await host.save("editor", "The user prefers dark mode in the editor", "chat");
  await host.save("db", "The database runs PostgreSQL 16 on port 5432", "docs");
  await host.save("ci", "CI runs on GitHub Actions", "docs");
  const recalled = await host.call("memory.recall", { query: "which database port is used?" });
  expect(recalled["kind"]).toBe("recalled");
  expect(ids(recalled as never)).toEqual(["db"]);
  expect(recalled["considered"]).toBe(3);
  expect(hits(recalled)[0]).toMatchObject({
    id: "db",
    relevance: 1,
    pinned: false,
    matched: ["database", "port"],
    source: { kind: "artifact", label: "docs" },
    sessionId: "session",
    writtenAt: START,
  });
  expect(hits(recalled)[0]?.score).toBeGreaterThan(1);
});

it("ranks by how well the words match, not by order of saving", async () => {
  const host = fakeHost();
  await host.save("a", "Deploys happen on Fridays");
  await host.save("b", "Deploy the staging database migration before the production database");
  await host.save("c", "Staging database credentials rotate monthly");
  const recalled = await host.call("memory.recall", { query: "staging database migration" });
  expect(ids(recalled as never)).toEqual(["b", "c"]);
  expect(hits(recalled)[0]?.score).toBeGreaterThan(hits(recalled)[1]?.score ?? Infinity);
});

it("a newer memory outranks an older one with the same words, and the weight is a setting", async () => {
  const host = fakeHost();
  await host.save("a-old", "Release notes go in the changelog");
  age(60);
  await host.save("b-new", "Release notes go in the changelog");
  const query = { query: "release notes changelog" };
  const recent = await host.call("memory.recall", query);
  expect(ids(recent as never)).toEqual(["b-new", "a-old"]);
  expect(hits(recent)[0]?.recency).toBeGreaterThan(hits(recent)[1]?.recency ?? Infinity);
  host.config.value = { recencyWeight: 0 };
  const flat = await host.call("memory.recall", query);
  expect(ids(flat as never)).toEqual(["a-old", "b-new"]);
});

it("the half-life decides how fast memories age", async () => {
  const host = fakeHost({ config: { recencyHalfLifeDays: 1 } });
  await host.save("a", "Backups run nightly");
  age(10);
  const fast = await host.call("memory.recall", { query: "backups" });
  host.config.value = { recencyHalfLifeDays: 3650 };
  const slow = await host.call("memory.recall", { query: "backups" });
  expect(hits(fast)[0]?.recency).toBeLessThan(0.01);
  expect(hits(slow)[0]?.recency).toBeGreaterThan(0.99);
});

it("pinning lifts a memory above an equal match, unpinning drops it, and pinBoost is a setting", async () => {
  const host = fakeHost();
  await host.save("a", "Lint runs before every commit");
  await host.save("b", "Lint runs before every commit");
  const query = { query: "lint commit" };
  expect(ids((await host.call("memory.recall", query)) as never)).toEqual(["a", "b"]);
  expect(await host.call("memory.pin", { id: "b", pinned: true })).toEqual({
    kind: "pinned",
    id: "b",
    pinned: true,
  });
  const pinned = await host.call("memory.recall", query);
  expect(ids(pinned as never)).toEqual(["b", "a"]);
  expect(hits(pinned)[0]?.pinned).toBe(true);
  host.config.value = { pinBoost: 0 };
  expect(ids((await host.call("memory.recall", query)) as never)).toEqual(["a", "b"]);
  host.config.value = null;
  await host.call("memory.pin", { id: "b", pinned: false });
  expect(ids((await host.call("memory.recall", query)) as never)).toEqual(["a", "b"]);
});

it("a pin never makes an unrelated memory match, and pinning a missing memory is refused", async () => {
  const host = fakeHost();
  await host.save("a", "Tabs are used for indentation");
  await host.save("b", "The cache lives in redis");
  await host.call("memory.pin", { id: "b", pinned: true });
  expect(ids((await host.call("memory.recall", { query: "indentation" })) as never)).toEqual(["a"]);
  expect(await host.call("memory.pin", { id: "nope", pinned: true })).toMatchObject({
    kind: "refused",
  });
});

it("limit caps the results and says when more matched; the default limit is a setting", async () => {
  const host = fakeHost({ config: { recallTopK: 2 } });
  for (const id of ["a", "b", "c", "d"]) await host.save(id, "Shared deploy checklist item");
  const capped = await host.call("memory.recall", { query: "deploy checklist", limit: 3 });
  expect(capped["results"]).toHaveLength(3);
  expect(capped["more"]).toBe(true);
  expect((await host.call("memory.recall", { query: "deploy checklist" }))["results"]).toHaveLength(
    2,
  );
});

it("an empty store or a query of only filler words ranks nothing", () => {
  const settings = { recencyWeight: 0.5, recencyHalfLifeDays: 30, pinBoost: 0.5 };
  expect(rank([], "anything", settings, new Set(), START)).toEqual([]);
  const record = {
    id: "a",
    text: "anything of the kind",
    source: { kind: "user" as const, label: "chat", reference: null },
    writtenBy: {
      runId: "run",
      operationId: "operation",
      occurrenceId: "occurrence",
      packageDigest: "digest",
      generation: "generation",
    },
  };
  expect(rank([record], "the of", settings, new Set(), START)).toEqual([]);
});

it("project scope keeps a memory to the workspace it was saved in unless it is global; profile scope shows all", async () => {
  const state = new Map<string, { revision: string; value: unknown }>();
  const here = fakeHost({ state, workspace: "/work/a" });
  await here.save("port-a", "The database port here is 5432");
  await here.call("memory.write", {
    id: "port-all",
    text: "Every database port is firewalled",
    source: "chat",
    global: true,
  });
  const recalled = async (host: FakeHost) =>
    ids(await host.call("memory.recall", { query: "database port" })).toSorted();
  expect(await recalled(here)).toEqual(["port-a", "port-all"]);
  const elsewhere = fakeHost({ state, workspace: "/work/b" });
  expect(await recalled(elsewhere)).toEqual(["port-all"]);
  expect(await searched(elsewhere)).not.toContain('"id":"port-a"');
  // Reading by id still works anywhere.
  expect(await elsewhere.call("memory.read", { id: "port-a" })).toMatchObject({
    value: { kind: "read" },
  });
  const everywhere = fakeHost({ state, workspace: "/work/b", config: { scope: "profile" } });
  expect(await recalled(everywhere)).toEqual(["port-a", "port-all"]);
  expect(await searched(everywhere)).toContain('"id":"port-a"');
});
