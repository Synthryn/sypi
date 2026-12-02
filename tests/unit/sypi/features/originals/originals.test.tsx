import { afterEach, describe, expect, it } from "vitest";
import type { OriginalRead } from "../../../../../apps/sypi/src/runtime/originals.ts";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { deferred } from "../usage/saved-harness.tsx";
import { FakeOriginals, REF, mountOriginals, unmountOriginals } from "./harness.tsx";

afterEach(unmountOriginals);

const partial = (text: string, total: number, truncated = true): OriginalRead => ({
  status: "available",
  text,
  truncated,
  totalBytes: total,
  capture: undefined,
  pinned: false,
});

describe("original output page", () => {
  it("reads the stored original in place of the transcript and pins only that original", async () => {
    const originals = new FakeOriginals();
    const m = await mountOriginals(originals);
    await m.open();
    expect(m.frame()).not.toContain("TRANSCRIPT");
    expect(originals.reads).toEqual([REF]);
    expect(m.frame()).toContain("STORED BYTES");
    expect(m.frame()).toContain("Stored original.");
    expect(m.flat()).toContain("Only original bytes expire. History and receipts are kept.");
    expect(m.frame()).toContain("Retention: 7 days");
    await m.keys("p");
    expect(originals.pins).toEqual([true]);
    expect(m.frame()).toContain("Original pinned; it will not expire.");
    expect(m.frame()).toContain("Unpin original");
    await m.view.user.press(m.view.getByText("Unpin original"));
    await m.settle();
    expect(originals.pins).toEqual([true, false]);
    expect(m.frame()).toContain("Original unpinned; normal retention applies.");
  });

  it("keeps reading keys after a button press", async () => {
    const originals = new FakeOriginals();
    const m = await mountOriginals(originals);
    await m.open();
    await m.view.user.press(m.view.getByText("Pin original"));
    await m.settle();
    await m.keys("p");
    expect(originals.pins).toEqual([true, false]);
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TRANSCRIPT");
  });

  it("scrolls to the last line between the shell header and status line", async () => {
    const originals = new FakeOriginals();
    const text = Array.from({ length: 60 }, (_, at) => `line ${at + 1}`).join("\n");
    originals.onRead = () => Promise.resolve({ ...partial(text, 100, false), pinned: false });
    const m = await mountOriginals(originals, { shellRows: true });
    await m.open();
    await m.keys("{PageDown}{PageDown}{PageDown}{PageDown}");
    expect(m.frame()).toContain("line 60");
    expect(m.frame()).toMatch(/Esc\s+close/u);
  });

  it("says an expired original is gone but history and receipts remain, and offers no pin", async () => {
    const originals = new FakeOriginals();
    originals.onRead = () => Promise.resolve({ status: "expired", capture: undefined });
    const m = await mountOriginals(originals);
    await m.open();
    expect(m.flat()).toContain(
      "Original expired. Stored bytes were removed; history and receipts remain.",
    );
    expect(m.flat()).toContain("The producer was not rerun.");
    expect(m.frame()).not.toContain("Pin original");
    await m.keys("p");
    expect(originals.pins).toEqual([]);
  });

  it("clears the original when pinning finds it expired meanwhile", async () => {
    const originals = new FakeOriginals();
    originals.pinResult = "expired";
    const m = await mountOriginals(originals);
    await m.open();
    await m.keys("p");
    expect(m.frame()).toContain("Original expired; pinning cannot restore bytes.");
    expect(m.frame()).not.toContain("STORED BYTES");
    expect(m.frame()).not.toContain("Pin original");
  });

  it("pages a partial original one bounded byte window at a time", async () => {
    const originals = new FakeOriginals();
    originals.onRead = () => Promise.resolve(partial("aaaaaaaa", 30_000));
    originals.onWindow = (offset) =>
      Promise.resolve({
        status: "available",
        text: offset === 8 ? "bbbbbbbb" : offset === 8200 ? undefined : "cccccccc",
        base64: "Ynl0ZXM=",
        byteLength: offset === 8200 ? 8192 : 8,
        capture: undefined,
      });
    const m = await mountOriginals(originals);
    await m.open();
    expect(m.flat()).toContain("Bytes 0–8 of 30000 · one stored JSON window · producer not rerun");
    expect(m.frame()).toContain("aaaaaaaa");
    await m.keys("{ArrowLeft}");
    expect(originals.windows).toEqual([]);
    await m.keys("{ArrowRight}");
    expect(originals.windows).toEqual([[8, 8192]]);
    expect(m.flat()).toContain("Bytes 8–16 of 30000");
    expect(m.frame()).toContain("bbbbbbbb");
    expect(m.frame()).not.toContain("aaaaaaaa");
    await m.view.user.press(m.view.getByRole("button", { name: "Next byte window" }));
    await m.settle();
    expect(originals.windows.at(-1)).toEqual([16, 8192]);
    expect(m.frame()).toContain("cccccccc");
    await m.view.user.press(m.view.getByRole("button", { name: "Previous byte window" }));
    await m.settle();
    expect(originals.windows.at(-1)).toEqual([0, 8192]);
    expect(m.flat()).toContain("Bytes 0–8");
  });

  it("shows a window that ends inside a character as its stored bytes", async () => {
    const originals = new FakeOriginals();
    originals.onRead = () => Promise.resolve(partial("é", 30_000));
    originals.onWindow = () =>
      Promise.resolve({
        status: "available",
        text: undefined,
        base64: "w6k=",
        byteLength: 3,
        capture: undefined,
      });
    const m = await mountOriginals(originals);
    await m.open();
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("w6k=");
    expect(m.flat()).toContain("Window splits a UTF-8 character · showing base64 of stored bytes");
    originals.onWindow = () =>
      Promise.resolve({
        status: "available",
        text: "ok",
        base64: "b2s=",
        byteLength: 2,
        capture: undefined,
      });
    await m.keys("{ArrowRight}");
    expect(m.frame()).not.toContain("Window splits");
  });

  it("stops paging when the original expires under the window", async () => {
    const originals = new FakeOriginals();
    originals.onRead = () => Promise.resolve(partial("aaaa", 30_000));
    originals.onWindow = () => Promise.resolve({ status: "expired", capture: undefined });
    const m = await mountOriginals(originals);
    await m.open();
    await m.keys("{ArrowRight}");
    expect(m.flat()).toContain("Original expired.");
    expect(m.frame()).not.toContain("aaaa");
    expect(m.frame()).not.toContain("Next byte window");
    await m.keys("{ArrowRight}");
    expect(originals.windows).toHaveLength(1);
  });

  it("keeps capture completeness apart from how much was read", async () => {
    const originals = new FakeOriginals();
    originals.onRead = () =>
      Promise.resolve({
        status: "available",
        text: "whole",
        truncated: false,
        totalBytes: 5,
        capture: { partial: true, limitBytes: 65_536 },
        pinned: false,
      });
    const m = await mountOriginals(originals);
    await m.open();
    expect(m.frame()).toContain("Stored original.");
    expect(m.flat()).toContain(
      "Capture interrupted or limited; storage limit 65536 bytes per stream.",
    );
    originals.onRead = () =>
      Promise.resolve({ status: "expired", capture: { partial: true, limitBytes: undefined } });
    await m.open();
    expect(m.flat()).toContain("Capture interrupted or limited.");
    expect(m.flat()).not.toContain("storage limit");
  });

  it("edits the retention days and reloads the value when it changed elsewhere", async () => {
    const originals = new FakeOriginals();
    const m = await mountOriginals(originals);
    await m.open();
    await m.keys("d");
    expect(m.frame()).toContain("Retention days");
    await m.keys("{Backspace}{Backspace}x30{Enter}");
    expect(originals.saves).toEqual([[0, 30]]);
    expect(m.flat()).toContain("Retention saved.");
    expect(m.frame()).toContain("Retention: 30 days");
    originals.saveResult = { status: "conflict", revision: 5, days: 90 };
    await m.keys("d");
    await m.keys("{Enter}");
    expect(m.flat()).toContain("Retention changed elsewhere; current value reloaded.");
    expect(m.frame()).toContain("Retention: 90 days");
    await m.keys("d");
    await m.keys("{Backspace}{Backspace}{Enter}");
    expect(m.flat()).toContain("Enter a whole number of days.");
    expect(originals.saves).toHaveLength(2);
    await m.keys("{Escape}");
    expect(m.frame()).not.toContain("Enter save");
    expect(m.frame()).toContain("Original outputs");
  });

  it("drops a read that arrives after another original was opened or the page closed", async () => {
    const first = deferred<OriginalRead>();
    const originals = new FakeOriginals();
    originals.onRead = (ref) =>
      ref.effectId === "call-a" ? first.promise : Promise.resolve(partial("SECOND", 10));
    const m = await mountOriginals(originals);
    await m.open();
    expect(m.frame()).toContain("Reading the stored original");
    await m.open({ submissionId: "request-a", effectId: "call-b" });
    first.resolve(partial("FIRST", 5, false));
    await m.settle();
    expect(m.frame()).toContain("SECOND");
    expect(m.frame()).not.toContain("FIRST");

    const late = deferred<OriginalRead>();
    originals.onRead = () => late.promise;
    await m.open({ submissionId: "request-b", effectId: "call-c" });
    await m.keys("{Escape}");
    late.resolve(partial("AFTER CLOSE", 5));
    await m.settle();
    expect(m.frame()).toContain("TRANSCRIPT");
    expect(m.frame()).not.toContain("AFTER CLOSE");
  });

  it("says a failed read failed and a runtime without originals has none", async () => {
    const originals = new FakeOriginals();
    originals.onRead = () => Promise.reject(new Error("offline"));
    const m = await mountOriginals(originals);
    await m.open();
    expect(m.flat()).toContain("Original output action failed. Refresh before retrying.");
    const none = await mountOriginals(undefined);
    await none.open();
    expect(none.frame()).toContain("This runtime keeps no stored originals");
  });

  it("scrolls a long original and keeps it within the window", async () => {
    const originals = new FakeOriginals();
    const text = Array.from({ length: 80 }, (_, index) => `row ${index + 1}`).join("\n");
    originals.onRead = () => Promise.resolve(partial(text, 800, false));
    const m = await mountOriginals(originals);
    await m.open();
    expect(m.frame()).toContain("row 1\n");
    expect(m.frame()).not.toContain("row 40");
    await m.keys("{PageDown}");
    expect(m.frame()).not.toContain("row 1\n");
    await m.keys("{PageDown}".repeat(20));
    expect(m.frame()).toContain("row 80");
  });

  it("follows its wording, keys and window size settings", async () => {
    const originals = new FakeOriginals();
    originals.onRead = () => Promise.resolve(partial("aaaa", 30_000));
    originals.onWindow = () =>
      Promise.resolve({
        status: "available",
        text: "next",
        base64: "",
        byteLength: 4,
        capture: undefined,
      });
    const m = await mountOriginals(originals);
    m.config.set(
      testConfig({
        originals: {
          title: "Saved output",
          windowBytes: 1024,
          keyNext: "n",
          next: "Later bytes",
          window: "{start}-{end}/{total}",
        },
      }),
    );
    await m.settle();
    await m.open();
    expect(m.frame()).toContain("Saved output");
    expect(m.frame()).toContain("Later bytes");
    expect(m.frame()).toContain("0-4/30000");
    await m.keys("{ArrowRight}");
    expect(originals.windows).toEqual([]);
    await m.keys("n");
    expect(originals.windows).toEqual([[4, 1024]]);
    expect(m.frame()).toContain("4-8/30000");
  });
});
