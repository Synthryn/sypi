import { describe, expect, it } from "vitest";
import type { ContributionRecord } from "../../../../../packages/protocol/src/plugin-contribution-snapshot.ts";
import type { AddressRun } from "../../../../../packages/runtime/src/addresses/types.ts";
import { pluginAddresses } from "../../../../../packages/runtime/src/service/application/addresses.ts";
import type { RuntimeContext } from "../../../../../packages/runtime/src/service/application/context.ts";

const record = (
  packageId: string,
  overrides: { readonly id?: string; readonly readOnly?: boolean } = {},
): ContributionRecord =>
  ({
    key: { origin: "local", packageId, contributionId: overrides.id ?? "address" },
    registrationId: `reg-${packageId}`,
    revision: "1",
    descriptor: {
      kind: "tool",
      contributionId: overrides.id ?? "address",
      consent: {
        family: "plugin",
        capability: "tool.invoke",
        readOnly: overrides.readOnly ?? true,
      },
    },
  }) as unknown as ContributionRecord;

function port(records: () => readonly ContributionRecord[]) {
  const calls: unknown[] = [];
  const ctx = {
    options: {
      pluginRoute: {
        permissions: () => [],
        dispatcher: {
          discover: () => records(),
          invokeTool: async (_ref: unknown, input: unknown) => {
            calls.push(input);
            return { status: "completed", output: { text: "one\ntwo\nthree" } };
          },
        },
      },
    },
  } as unknown as RuntimeContext;
  const run = {
    profileId: "p",
    runId: "run",
    configRevision: "c",
    scope: { identity: {}, submissionId: "s", clientId: "c" },
    profile: { profile: {} },
  } as unknown as AddressRun;
  return { addresses: pluginAddresses(ctx), run, calls };
}

describe("package address kinds", () => {
  it("takes a name from the package id, only for read-only address tools, never a core name", () => {
    const { addresses, run } = port(() => [
      record("notion"),
      record("agents"),
      record("@acme/linear"),
      record("jira", { readOnly: false }),
      record("confluence", { id: "other" }),
    ]);
    // A scoped id takes the part after the slash.
    expect(addresses?.kinds(run).toSorted()).toEqual(["linear", "notion"]);
  });

  it("keeps the first package by id when two would take one name", () => {
    const { addresses, run } = port(() => [record("@b/docsx"), record("@a/docsx")]);
    expect(addresses?.kinds(run)).toEqual(["docsx"]);
  });

  it("calls the package with path and query, applies the line range, and drops the kind when disabled", async () => {
    let live = [record("notion")];
    const { addresses, run, calls } = port(() => live);
    const text = await addresses?.read(run, "notion", {
      kind: "notion",
      path: ["page", "abc"],
      query: { depth: "2" },
      range: { parts: [{ from: 2, to: 3 }] },
    });
    expect(text).toBe("two\nthree");
    expect(calls).toEqual([{ path: "page/abc", query: "depth=2" }]);
    live = [];
    expect(addresses?.kinds(run)).toEqual([]);
    await expect(
      addresses?.read(run, "notion", { kind: "notion", path: [], query: {} }),
    ).rejects.toThrow(/not enabled/u);
  });
});
