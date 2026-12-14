import { describe, expect, it } from "vitest";
import { AddressRuntime } from "../../../../packages/runtime/src/addresses/runtime.ts";
import type { AddressRun } from "../../../../packages/runtime/src/addresses/types.ts";
import {
  packageHelpTools,
  pluginAddresses,
} from "../../../../packages/runtime/src/service/application/addresses.ts";
import type { RuntimeContext } from "../../../../packages/runtime/src/service/application/context.ts";

const tool = (packageId: string, contributionId: string, extra: object = {}) => ({
  key: { origin: "local", packageId, contributionId },
  registrationId: `${packageId}/${contributionId}`,
  revision: "1",
  descriptor: {
    kind: "tool",
    contributionId,
    description: `${packageId} ${contributionId}`,
    consent: { readOnly: true },
    inputSchema: {
      type: "object",
      properties: { repo: { type: "string", description: "which repository" } },
    },
    ...extra,
  },
});
const records = [
  tool("lister", "address"),
  // The list tool sorts before its read tool here, as it may for any package.
  tool("lister", "address-list"),
  tool("plain", "address"),
  tool("lister", "lister_read"),
];
const invoked: { registrationId: string; input: Record<string, string> }[] = [];
const answer = (registrationId: string, input: Record<string, string>) => {
  if (registrationId === "lister/address-list")
    return {
      entries: [
        { path: "a/one", detail: "first" },
        { path: "", detail: "no path: dropped" },
        { path: "a/two", detail: "second" },
        { detail: "not a string path: dropped" },
        { path: `a/${"x".repeat(600)}`, detail: "too long: dropped" },
        { path: "a/bad\nname", detail: "control char: dropped" },
        { path: "a/../b", detail: "dot-dot: dropped" },
        { path: "a/./b", detail: "dot: dropped" },
        { path: "a//b", detail: "empty segment: dropped" },
      ],
    };
  return { text: `read ${input["path"]}` };
};
const context = {
  options: {
    pluginRoute: {
      dispatcher: {
        discover: () => records,
        invokeTool: async (target: { registrationId: string }, input: Record<string, string>) => {
          invoked.push({ registrationId: target.registrationId, input });
          return { status: "completed", output: answer(target.registrationId, input) };
        },
      },
      permissions: () => ({}),
    },
  },
} as unknown as RuntimeContext;
const run = {
  profileId: "p",
  runId: "r",
  configRevision: "c",
  scope: {},
  profile: { profile: {} },
} as unknown as AddressRun;
const runtime = new AddressRuntime([], () => pluginAddresses(context));

describe("package address lists", () => {
  it("lists what a package's address-list tool names, and nothing for a package without one", async () => {
    invoked.length = 0;
    expect((await runtime.list(run, "lister")).map((entry) => entry.path)).toEqual([
      "a/one",
      "a/two",
    ]);
    expect(invoked).toEqual([
      { registrationId: "lister/address-list", input: { path: "", query: "" } },
    ]);
    expect(await runtime.list(run, "plain")).toEqual([]);
    expect((await runtime.complete(run, "lister", "a/t")).map((entry) => entry.path)).toEqual([
      "a/two",
    ]);
  });

  it("searches the bare kind entry by entry only when the package lists", async () => {
    const found = await runtime.entries(run, "@lister");
    expect(found?.entries).toEqual([
      { address: "@lister/a/one", text: "read a/one" },
      { address: "@lister/a/two", text: "read a/two" },
    ]);
    expect(await runtime.entries(run, "@plain")).toBeUndefined();
  });
});

describe("@help for package tools", () => {
  it("names the tools a package contributes, with their parameters, and leaves out its address tools", () => {
    const help = packageHelpTools(context, { profileId: "p" });
    expect(help.map((entry) => entry.description)).toEqual(["lister lister_read"]);
    expect(help[0]?.name).toMatch(/lister__lister_read/u);
    expect(help[0]?.topics.map((topic) => topic.name)).toEqual(["repo"]);
  });
});
