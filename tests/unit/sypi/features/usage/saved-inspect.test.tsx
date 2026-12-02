import { afterEach, describe, expect, it } from "vitest";
import type {
  ContributorEntry,
  Contributors,
} from "../../../../../apps/sypi/src/runtime/saved-requests.ts";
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

const entry = (n: number, kind = "user-message"): ContributorEntry => ({
  kind,
  format: "responses",
  sourceId: `conversation-v1:profile:${n}`,
  checksum: `sha256:${String(n).padStart(4, "0")}`,
});

const withContributors = (read: () => Promise<Contributors>): FakeSaved => {
  const saved = new FakeSaved();
  saved.pages = { "": { requests: [request(1)], cursor: undefined } };
  saved.receipts = { "sub-1": () => Promise.resolve(receipt([call("a")])) };
  saved.contributorReads = { "sub-1": read };
  return saved;
};

const inspect = async (saved: FakeSaved) => {
  const m = await mountSaved(saved);
  await m.open();
  await m.keys("r{Enter}");
  return m;
};

describe("saved request contributors", () => {
  it("reads only on Inspect and shows the redacted structure", async () => {
    const saved = withContributors(() =>
      Promise.resolve({
        status: "available",
        requests: [
          {
            effectId: "req-a",
            status: "available",
            contributors: [entry(1), entry(2, "tool-result")],
          },
        ],
      }),
    );
    const m = await inspect(saved);
    expect(saved.contributorCalls).toEqual([]);
    await m.keys("i");
    expect(saved.contributorCalls).toEqual(["sub-1"]);
    expect(m.flat()).toContain("Saved contributors: available.");
    expect(m.flat()).toContain("Request 1 of 1: req-a; available. Contributor 1 of 2.");
    expect(m.flat()).toContain(
      "user-message; responses; sourceId: conversation-v1:profile:1; checksum: sha256:0001; content: redacted",
    );
    expect(m.flat()).toContain("Checksums are not content-integrity proof");
    await m.keys("{ArrowDown}");
    expect(m.flat()).toContain("Contributor 2 of 2");
    expect(m.flat()).toContain("tool-result; responses");
    await m.keys("{ArrowDown}");
    expect(m.flat()).toContain("Contributor 2 of 2");
  });

  it("walks a large readback by first, last, request and contributor", async () => {
    const many = Array.from({ length: 250 }, (_, index) => entry(index + 1));
    const saved = withContributors(() =>
      Promise.resolve({
        status: "available",
        requests: [
          { effectId: "req-a", status: "available", contributors: many },
          { effectId: "req-b", status: "unknown", contributors: [entry(900)] },
        ],
      }),
    );
    const m = await inspect(saved);
    await m.keys("i");
    await m.keys("{End}");
    expect(m.flat()).toContain("Contributor 250 of 250");
    expect(m.flat()).toContain("sha256:0250");
    await m.keys("{Home}");
    expect(m.flat()).toContain("Contributor 1 of 250");
    await m.keys("{ArrowRight}");
    expect(m.flat()).toContain("Request 2 of 2: req-b; unknown. Contributor 1 of 1.");
    await m.keys("{ArrowRight}");
    expect(m.flat()).toContain("Request 2 of 2");
    await m.keys("{ArrowLeft}");
    expect(m.flat()).toContain("Request 1 of 2: req-a");
    expect(m.flat()).toContain("Contributor 1 of 250");
  });

  it("tells unknown from unavailable and empty requests from none", async () => {
    let status: Contributors["status"] = "unknown";
    const saved = withContributors(() => Promise.resolve({ status, requests: [] }));
    const m = await inspect(saved);
    await m.keys("i");
    expect(m.flat()).toContain("Saved contributors: unknown.");
    expect(m.flat()).toContain("No saved contributor requests.");
    await m.keys("{Escape}");
    status = "unavailable";
    await m.keys("i");
    expect(m.flat()).toContain("Saved contributors: unavailable.");

    saved.contributorReads = {
      "sub-1": () =>
        Promise.resolve({
          status: "available",
          requests: [{ effectId: "bare", status: "unavailable", contributors: [] }],
        }),
    };
    await m.keys("{Escape}");
    await m.keys("i");
    expect(m.flat()).toContain("Contributor 0 of 0");
    expect(m.flat()).toContain("No saved contributors for this request.");
  });

  it("refuses unsupported runtimes, failed reads and another request's answer", async () => {
    const full = withContributors(() => Promise.reject(new Error("offline")));
    const bare = { page: full.page.bind(full), receipt: full.receipt.bind(full) };
    const unsupported = await mountSaved(bare);
    await unsupported.open();
    await unsupported.keys("r{Enter}i");
    expect(unsupported.flat()).toContain(
      "Contributor inspection unavailable: unsupported runtime.",
    );

    const failed = await inspect(full);
    await failed.keys("i");
    expect(failed.flat()).toContain("could not be read; evidence unavailable");

    full.contributorReads = {
      "sub-1": () => Promise.reject(new Error("contributor identity mismatch")),
    };
    await failed.keys("{Escape}");
    await failed.keys("i");
    expect(failed.flat()).toContain("Contributor identity mismatch; evidence unavailable.");
  });

  it("drops a contributor readback that arrives after Escape", async () => {
    const late = deferred<Contributors>();
    const saved = withContributors(() => late.promise);
    const m = await inspect(saved);
    await m.keys("i");
    expect(m.flat()).toContain("Reading saved contributor structure");
    await m.keys("{Escape}");
    late.resolve({
      status: "available",
      requests: [{ effectId: "LATE", status: "available", contributors: [entry(1)] }],
    });
    await m.settle();
    expect(m.frame()).not.toContain("LATE");
    expect(m.flat()).toContain("Inspect call 1 of 1");
  });

  it("follows its key and wording settings", async () => {
    const saved = withContributors(() =>
      Promise.resolve({
        status: "available",
        requests: [{ effectId: "req-a", status: "available", contributors: [entry(7)] }],
      }),
    );
    const m = await inspect(saved);
    m.config.set(
      testConfig({
        receipts: { keyInspect: "k", contributorLine: "{kind}@{checksum}" },
      }),
    );
    await m.settle();
    await m.keys("i");
    expect(saved.contributorCalls).toEqual([]);
    await m.keys("k");
    expect(m.flat()).toContain("user-message@sha256:0007");
    expect(m.flat()).not.toContain("content: redacted");
  });
});
