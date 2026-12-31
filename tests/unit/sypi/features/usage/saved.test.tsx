import { afterEach, describe, expect, it } from "vitest";
import type { Allowance } from "../../../../../apps/sypi/src/runtime/saved-requests.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import {
  FakeSaved,
  call,
  deferred,
  mountSaved,
  receipt,
  request,
  unmountSaved,
} from "./saved-harness.tsx";

afterEach(unmountSaved);

describe("saved request list", () => {
  it("reads nothing until Refresh and lists newest admission first", async () => {
    const saved = new FakeSaved();
    saved.pages = {
      "": { requests: [request(10), request(9), request(2, "pending")], cursor: undefined },
    };
    const m = await mountSaved(saved);
    await m.open();
    expect(m.frame()).not.toContain("TRANSCRIPT");
    expect(m.frame()).toContain("Nothing read yet");
    expect(m.frame()).toContain("r read");
    expect(saved.pageCalls).toEqual([]);
    await m.keys("r");
    expect(saved.pageCalls).toEqual([undefined]);
    const rows = m.lines().filter((line) => line.includes("sub-"));
    expect(rows.map((row) => /sub-\d+/u.exec(row)?.[0])).toEqual(["sub-10", "sub-9", "sub-2"]);
    expect(rows[2]).toContain("pending");
    expect(rows[0]).toContain("completed");
  });

  it("pages to older requests without replaying the newer ones", async () => {
    const saved = new FakeSaved();
    saved.pages = {
      "": { requests: [request(5), request(4)], cursor: "c1" },
      c1: { requests: [request(3), request(2)], cursor: undefined },
    };
    const m = await mountSaved(saved);
    await m.open();
    await m.keys("r");
    expect(m.frame()).toContain("older requests are available");
    await m.keys("m");
    expect(saved.pageCalls).toEqual([undefined, "c1"]);
    const ids = m.lines().flatMap((line) => /sub-\d+/u.exec(line) ?? []);
    expect(ids.map(String)).toEqual(["sub-5", "sub-4", "sub-3", "sub-2"]);
    expect(m.frame()).not.toContain("older requests are available");
    await m.keys("m");
    expect(saved.pageCalls).toHaveLength(2);
  });

  it("says when the runtime keeps no catalogue, has no requests or fails", async () => {
    const none = await mountSaved(undefined);
    await none.open();
    expect(none.frame()).toContain("cannot list saved requests");
    await none.keys("r");
    expect(none.frame()).toContain("cannot list saved requests");

    const saved = new FakeSaved();
    saved.pages = { "": { requests: [], cursor: undefined } };
    const empty = await mountSaved(saved);
    await empty.open();
    await empty.keys("r");
    expect(empty.frame()).toContain("No saved request yet");

    saved.pages = {};
    await empty.keys("r");
    expect(empty.frame()).toContain("could not be read");
  });

  it("keeps a long request identity on one line in a narrow window", async () => {
    const saved = new FakeSaved();
    const long = "sub-" + "x".repeat(120);
    saved.pages = { "": { requests: [{ ...request(1), submissionId: long }], cursor: undefined } };
    const m = await mountSaved(saved, { columns: 40 });
    await m.open();
    await m.keys("r");
    expect(m.lines().filter((line) => line.includes("sub-x"))).toHaveLength(1);
    expect(m.view.getByRole("button", { name: "Close" })).toBeDefined();
  });

  it("selects with the arrow keys and opens the chosen request", async () => {
    const saved = new FakeSaved();
    saved.receipts = { "sub-2": () => Promise.resolve(receipt([call("effect-two")])) };
    const m = await mountSaved(saved);
    await m.open();
    await m.keys("r");
    await m.keys("{ArrowDown}{Enter}");
    expect(saved.receiptCalls).toEqual(["sub-2"]);
    expect(m.frame()).toContain("effect-two");
    await m.keys("{Escape}");
    await m.view.user.press(m.view.getByText(/sub-1/u));
    await m.settle();
    expect(saved.receiptCalls).toEqual(["sub-2", "sub-1"]);
  });

  it("keeps the selected request on screen between the shell header and status line", async () => {
    const saved = new FakeSaved();
    saved.pages = {
      "": {
        requests: Array.from({ length: 40 }, (_, at) => request(40 - at)),
        cursor: undefined,
      },
    };
    const m = await mountSaved(saved, { shellRows: true });
    await m.open();
    await m.keys("r");
    await m.keys("{ArrowDown}".repeat(30));
    expect(m.frame()).not.toContain("❯");
    expect(m.frame()).toMatch(/31\.\s+sub-10/u);
    expect(m.flat()).toContain("sub-10");
    expect(m.frame()).toMatch(/Esc\s+close/u);
  });

  it("keeps reading keys after a pointer press", async () => {
    const saved = new FakeSaved();
    saved.receipts = { "sub-1": () => Promise.resolve(receipt([call("effect-one")])) };
    const m = await mountSaved(saved);
    await m.open();
    await m.keys("r");
    await m.view.user.press(m.view.getByText(/sub-1/u));
    await m.settle();
    expect(m.frame()).toContain("effect-one");
    await m.keys("{Escape}");
    expect(m.frame()).not.toContain("effect-one");
  });
});

describe("saved request receipts", () => {
  it("shows provider counts, unknown values and spend that stays unknown", async () => {
    const saved = new FakeSaved();
    saved.receipts = { "sub-3": () => Promise.resolve(receipt([call("effect-a")], "unknown")) };
    saved.pages = { "": { requests: [request(3)], cursor: undefined } };
    const m = await mountSaved(saved);
    await m.open();
    await m.keys("r{Enter}");
    expect(m.frame()).toContain("Saved receipts: unknown");
    expect(m.frame()).toContain("Provider-reported Input tokens: 120");
    expect(m.frame()).toContain("Provider-reported Reasoning output tokens: unknown");
    expect(m.frame()).toContain("Provider-reported API spend (USD): unknown");
    expect(m.frame()).toContain("Saved request API spend (USD): unknown");
    expect(m.frame()).not.toContain("API spend (USD): 0");
  });

  it("totals the spend providers reported and says when some calls reported none", async () => {
    const saved = new FakeSaved();
    saved.pages = { "": { requests: [request(1)], cursor: undefined } };
    saved.receipts = {
      "sub-1": () =>
        Promise.resolve(
          receipt([call("priced", { costUsd: 0.00012 }), call("unpriced", { request: 2 })]),
        ),
    };
    const m = await mountSaved(saved);
    await m.open();
    await m.keys("r{Enter}");
    expect(m.frame()).toContain("Provider-reported API spend (USD): 0.00012");
    expect(m.frame()).toContain("Saved request API spend (USD): 0.00012");
    expect(m.frame()).toContain("partial; missing receipt spend unknown");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Inspect call 2 of 2: unpriced");
    expect(m.frame()).toContain("API spend (USD): unknown");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Inspect call 2 of 2");
    await m.keys("{ArrowLeft}");
    expect(m.frame()).toContain("Inspect call 1 of 2: priced");
  });

  it("shows a reviewer call's captured model and an unknown attribution", async () => {
    const saved = new FakeSaved();
    saved.pages = { "": { requests: [request(1)], cursor: undefined } };
    saved.receipts = {
      "sub-1": () =>
        Promise.resolve(
          receipt(
            [
              call("review-known", {
                reviewer: { model: "captured-review-model", provider: "openai-responses" },
              }),
              call("review-unknown", {
                status: "unknown",
                outcome: null,
                sequence: null,
                reviewer: { model: null, provider: null },
              }),
            ],
            "unknown",
          ),
        ),
    };
    const m = await mountSaved(saved);
    await m.open();
    await m.keys("r{Enter}");
    expect(m.frame()).toContain("captured model: captured-review-model");
    expect(m.frame()).toContain("not whole-system spend");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("captured model: unknown; selected provider: unknown");
    expect(m.frame()).toContain("outcome: unknown; receipt: unknown; result sequence: unknown");
  });

  it("shows the allowance with its age and keeps it, marked stale, when a refresh fails", async () => {
    const saved = new FakeSaved();
    saved.pages = { "": { requests: [request(1)], cursor: undefined } };
    saved.receipts = { "sub-1": () => Promise.resolve(receipt([call("a")])) };
    const observed: Allowance = {
      account: "work-account",
      usage: {
        observedAt: "2026-10-29T10:00:00.000Z",
        windows: [
          {
            name: "five-hour",
            usedPercent: 42,
            resetsAt: "2026-10-29T15:00:00.000Z",
            windowMinutes: 300,
          },
        ],
      },
    };
    saved.allowanceRead = () => Promise.resolve(observed);
    let now = Date.parse("2026-10-29T10:02:00.000Z");
    const m = await mountSaved(saved, { now: () => now });
    await m.open();
    await m.keys("r{Enter}");
    expect(m.flat()).toContain("age 120 s");
    expect(m.flat()).toContain("observed 2026-10-29T10:00:00.000Z");
    expect(m.flat()).toContain("42% used");
    expect(m.flat()).toContain("account work-account, not this saved request");

    saved.allowanceRead = () => Promise.reject(new Error("offline"));
    now = Date.parse("2026-10-29T15:01:00.000Z");
    await m.keys("r");
    expect(m.flat()).toContain("stale; refresh failed");
    expect(m.flat()).toContain("age 18060 s");
    expect(m.flat()).toContain("reset 2026-10-29T15:00:00.000Z has passed");
    expect(m.flat()).not.toContain("42% used");

    saved.allowanceRead = () => Promise.resolve({ account: undefined, usage: undefined });
    await m.keys("r");
    expect(m.flat()).toContain("no timestamped quota reported");
  });

  it("keeps the last receipts when a refresh fails and refuses another request's answer", async () => {
    const saved = new FakeSaved();
    saved.pages = { "": { requests: [request(1)], cursor: undefined } };
    saved.receipts = { "sub-1": () => Promise.resolve(receipt([call("kept")])) };
    const m = await mountSaved(saved);
    await m.open();
    await m.keys("r{Enter}");
    saved.receipts = { "sub-1": () => Promise.reject(new Error("offline")) };
    await m.keys("r");
    expect(m.flat()).toContain("refresh failed; last known evidence is stale");
    expect(m.frame()).toContain("kept");
    saved.receipts = { "sub-1": () => Promise.reject(new Error("receipt identity mismatch")) };
    await m.keys("r");
    expect(m.frame()).toContain("identity mismatch; evidence unavailable");
  });

  it("drops a receipt that arrives after the view was left or its session changed", async () => {
    const late = deferred<ReturnType<typeof receipt>>();
    const saved = new FakeSaved();
    saved.pages = { "": { requests: [request(1)], cursor: undefined } };
    saved.receipts = { "sub-1": () => late.promise };
    const m = await mountSaved(saved);
    await m.open();
    await m.keys("r{Enter}");
    expect(m.frame()).toContain("Reading saved receipts");
    await m.keys("{Escape}");
    late.resolve(receipt([call("LATE-ONE")]));
    await m.settle();
    expect(m.frame()).not.toContain("LATE-ONE");
    expect(m.frame()).toContain("sub-1");
    expect(m.frame()).not.toContain("Reading saved receipts");

    const second = deferred<ReturnType<typeof receipt>>();
    saved.receipts = { "sub-1": () => second.promise };
    await m.keys("r{Enter}");
    m.client.switchSession("other");
    await m.settle();
    expect(m.frame()).toContain("TRANSCRIPT");
    second.resolve(receipt([call("LATE-TWO")]));
    await m.settle();
    expect(m.frame()).not.toContain("LATE-TWO");
    await m.open();
    expect(m.frame()).not.toContain("LATE-TWO");
  });

  it("leaves the view when an approval is requested so the approval stays reachable", async () => {
    const late = deferred<ReturnType<typeof receipt>>();
    const saved = new FakeSaved();
    saved.pages = { "": { requests: [request(1)], cursor: undefined } };
    saved.receipts = { "sub-1": () => late.promise };
    const m = await mountSaved(saved);
    await m.open();
    await m.keys("r{Enter}");
    m.emit({
      type: "approval.requested",
      approvalId: "a1",
      prompt: "run",
      sessionId: "s1",
      seq: 1,
    });
    await m.settle();
    late.resolve(receipt([call("AFTER-APPROVAL")]));
    await m.settle();
    expect(m.frame()).toContain("TRANSCRIPT");
    expect(m.frame()).not.toContain("AFTER-APPROVAL");
  });

  it("backs out one level at a time with Escape and with the painted Close", async () => {
    const saved = new FakeSaved();
    saved.pages = { "": { requests: [request(1)], cursor: undefined } };
    saved.receipts = { "sub-1": () => Promise.resolve(receipt([call("a")])) };
    const m = await mountSaved(saved);
    await m.open();
    await m.keys("r{Enter}");
    expect(m.frame()).toContain("Inspect call 1 of 1");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("sub-1");
    expect(m.frame()).not.toContain("Inspect call");
    await m.view.user.press(m.view.getByRole("button", { name: "Close" }));
    await m.settle();
    expect(m.frame()).toContain("TRANSCRIPT");
  });

  it("follows its labels, keys and the allowance setting", async () => {
    const saved = new FakeSaved();
    saved.pages = { "": { requests: [request(1)], cursor: undefined } };
    saved.receipts = { "sub-1": () => Promise.resolve(receipt([call("a")])) };
    saved.allowanceRead = () =>
      Promise.resolve({
        account: undefined,
        usage: { observedAt: "2026-10-29T10:00:00.000Z", windows: [] },
      });
    const m = await mountSaved(saved);
    m.config.set(
      testConfig({
        receipts: {
          title: "Ledger",
          keyRefresh: "x",
          requestLine: "#{n} {state}",
          stateCompleted: "done",
          callHeading: "Call {n}/{total}",
          showAllowance: false,
        },
        receiptFields: { inputTokens: "Prompt in" },
      }),
    );
    await m.settle();
    await m.open();
    expect(m.frame()).toContain("Ledger");
    await m.keys("r");
    expect(saved.pageCalls).toEqual([]);
    await m.keys("x");
    expect(m.frame()).toContain("#1 done");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Call 1/1");
    expect(m.frame()).toContain("Provider-reported Prompt in: 120");
    expect(m.frame()).not.toContain("Allowance observed");
  });
});
