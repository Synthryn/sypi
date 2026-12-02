import { describe, expect, it } from "vitest";
import { aggregate } from "../../../../../apps/sypi/src/client-modules/stats/aggregate.ts";
import { dayKey, UNDATED } from "../../../../../apps/sypi/src/features/ledger/ledger.ts";
import { FakeSource, callOf, newBook, session } from "./harness.ts";
import {
  rowOf,
  syncActive,
  syncAll,
} from "../../../../../apps/sypi/src/client-modules/stats/sync.ts";

const NOON = Date.UTC(2026, 10, 20, 12);
const options = { model: null, utc: true } as const;

describe("receipt reduction", () => {
  it("counts cache reads inside the input of APIs that bill them apart", () => {
    const row = rowOf(
      callOf("messages", {
        inputTokens: 100,
        outputTokens: 40,
        cacheReadInputTokens: 300,
        cacheCreationInputTokens: 50,
      }),
      "m",
    );
    expect(row).toMatchObject({ input: 450, output: 40, cached: 300, model: "m" });
  });

  it("leaves cached input inside the input of APIs that already include it", () => {
    const row = rowOf(
      callOf("responses", { inputTokens: 1000, outputTokens: 10, cachedInputTokens: 250 }, 0.5),
      null,
    );
    expect(row).toMatchObject({ input: 1000, output: 10, cached: 250, cost: 0.5 });
  });

  it("names a reviewer call by the model it captured", () => {
    const reviewed = {
      ...callOf("chat-completions", { promptTokens: 5 }),
      reviewer: { model: "rev", provider: "p" },
    };
    expect(rowOf(reviewed, "main").model).toBe("rev");
  });
});

const call = (input: number, finishedAt: number | null) =>
  callOf("responses", { inputTokens: input }, null, finishedAt);

describe("reading history", () => {
  it("reads each request once and keeps older history for the next pass", async () => {
    const source = new FakeSource();
    const a = session("a", "9");
    for (const n of [1, 2, 3, 4, 5])
      source.add(a, n, [callOf("responses", { inputTokens: n * 10 })]);
    const book = newBook();
    const first = await syncAll({ ...options, source, book, budget: 2 });
    expect(first).toMatchObject({ read: 2, more: true });
    expect(source.reads).toEqual(["a-5", "a-4"]);
    const second = await syncAll({ ...options, source, book, budget: 10 });
    expect(second).toMatchObject({ read: 3, more: false });
    expect(source.reads.toSorted()).toEqual(["a-1", "a-2", "a-3", "a-4", "a-5"]);
    const total = aggregate(book.ledger, { now: NOON, days: 7, utc: true });
    expect(total.input).toBe(0);
    expect(book.ledger.days[UNDATED]?.models["responses\0"]).toMatchObject({
      requests: 5,
      input: 150,
    });
    const third = await syncAll({ ...options, source, book, budget: 10 });
    expect(third.read).toBe(0);
  });

  it("dates each request by the finish time on its receipt, and leaves old receipts undated", async () => {
    const source = new FakeSource();
    const a = session("a", "9");
    const monday = Date.UTC(2026, 10, 16, 8);
    source.add(a, 1, [call(10, null)]);
    source.add(a, 2, [call(20, monday)]);
    source.add(a, 3, [call(30, NOON), call(40, NOON)]);
    const book = newBook();
    await syncAll({ ...options, source, book, budget: 10 });
    const day = (key: string) => Object.values(book.ledger.days[key]?.models ?? {})[0];
    expect(day("2026-11-16")).toMatchObject({ requests: 1, input: 20 });
    expect(day(dayKey(NOON, true))).toMatchObject({ requests: 2, input: 70 });
    expect(day(UNDATED)).toMatchObject({ requests: 1, input: 10 });
    const week = aggregate(book.ledger, { now: NOON, days: 7, utc: true });
    expect(week).toMatchObject({ requests: 3, input: 90, undated: 1 });
    expect(week.days.find((entry) => entry.day === "2026-11-16")?.requests).toBe(1);
  });

  it("counts a request that ends after the session was read, whatever the budget", async () => {
    const source = new FakeSource();
    const a = session("a", "9");
    source.activeId = "a";
    source.add(a, 1, [callOf("responses", { inputTokens: 10 }, null, NOON)]);
    const book = newBook();
    await syncActive({ ...options, source, book, budget: 10 });
    source.add(a, 2, [callOf("responses", { inputTokens: 20 }, null, NOON)]);
    source.add(a, 3, [], "pending");
    const result = await syncActive({ ...options, source, book, budget: 0 });
    // The pending request waits until it ends.
    expect(result.read).toBe(1);
    expect(Object.values(book.ledger.days[dayKey(NOON, true)]?.models ?? {})[0]).toMatchObject({
      requests: 2,
      input: 30,
    });
    source.requestsOf
      .get("a")
      ?.splice(0, 1, { submissionId: "a-3", sequence: "3", state: "completed" });
    source.receipts.set("a-3", [callOf("responses", { inputTokens: 5 }, null, NOON)]);
    await syncActive({ ...options, source, book, budget: 0 });
    expect(Object.values(book.ledger.days[dayKey(NOON, true)]?.models ?? {})[0]?.input).toBe(35);
  });

  it("skips a finished session whose latest request is already counted", async () => {
    const source = new FakeSource();
    const a = session("a", "2");
    source.add(a, 1, [callOf("responses", { inputTokens: 1 })]);
    source.add(a, 2, [callOf("responses", { inputTokens: 1 })]);
    const book = newBook();
    await syncAll({ ...options, source, book, budget: 10 });
    source.reads.length = 0;
    const pages: string[] = [];
    const watched = Object.create(source) as FakeSource;
    watched.requests = (owner, cursor) => {
      pages.push(owner.id);
      return source.requests(owner, cursor);
    };
    await syncAll({ ...options, source: watched, book, budget: 10 });
    expect(pages).toEqual([]);
  });

  it("reports a session that cannot be read and still reads the others", async () => {
    const source = new FakeSource();
    source.add(session("bad", "5"), 5, [callOf("responses", { inputTokens: 1 })]);
    source.add(session("good", "4"), 4, [callOf("responses", { inputTokens: 7 })]);
    const original = source.receipt.bind(source);
    source.receipt = (owner, id) =>
      owner.id === "bad" ? Promise.reject(new Error("identity mismatch")) : original(owner, id);
    const book = newBook();
    const result = await syncAll({ ...options, source, book, budget: 10 });
    expect(result.failure).toBe("identity mismatch");
    expect(book.ledger.days[UNDATED]?.models["responses\0"]?.input).toBe(7);
  });
});
