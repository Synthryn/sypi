import { afterAll, describe, expect, it } from "vitest";
import type { PluginHostInstance, PluginHostScope } from "sypi/sdk/host";
import { checkedInput, Refusal, SecurityConsumer, type Request } from "../src/consumer.ts";
import { makeWorkspace } from "./fixture.ts";

const workspace = makeWorkspace();
afterAll(workspace.remove);
const scope = {
  runtimeId: "runtime",
  historyId: "history",
  sessionId: "session",
  profileId: "profile",
  runId: "run",
  operationId: "op",
  generation: "generation",
  configRevision: "rev",
} as PluginHostScope;
const instance = {
  instanceId: "instance",
  profileId: "profile",
  generation: "g",
  package: { id: "security-scan" },
} as unknown as PluginHostInstance;

let settings: unknown = null;
const published: { view: { root: { children: unknown[] } } }[] = [];
const request = (async (method: string, params: Record<string, unknown>) => {
  if (method === "host.configuration.read")
    return { configRevision: "rev", configuration: settings };
  if (method === "host.effect.admit")
    return { actionId: "a", actionRevision: "r", remainingMs: 1000 };
  if (method === "host.effect.execute") return { status: "completed", value: { revision: "v2" } };
  throw new Error(`Unexpected host call ${method} ${JSON.stringify(params)}`);
}) as Request;
const spy: Request = ((method: string, params: { effect?: { delivery: never } }) => {
  if (method === "host.effect.admit" && params.effect) published.push(params.effect.delivery);
  return request(method as never, params as never);
}) as Request;
const consumer = new SecurityConsumer(
  instance,
  spy,
  { registrationId: "r", revision: "v1" },
  workspace.root,
);

const scanned = async (input: Record<string, unknown> = {}) =>
  (await consumer.invoke("occ", scope, "security.scan", input as never)) as {
    count: number;
    matches: { path: string }[];
  };

const labels = (nodes: unknown[]) => (nodes as { nodeId: string }[]).map((n) => n.nodeId);

describe("security.scan", () => {
  it("reads the package settings on every call", async () => {
    settings = null;
    const all = await scanned();
    settings = { minSeverity: "critical" };
    const critical = await scanned();
    settings = {
      ignore: ["node_modules", "src", "app", "cmd", "scripts", ".env", "config"],
      minSeverity: "low",
    };
    const none = await scanned();
    expect(critical.count).toBeLessThan(all.count);
    expect(critical.count).toBeGreaterThan(0);
    expect(none.count).toBe(0);
    settings = null;
  });

  it("refuses bad input and a bad configuration", async () => {
    expect(() => checkedInput({ path: "../x" })).toThrow(Refusal);
    expect(() => checkedInput({ path: "/etc" })).toThrow(Refusal);
    expect(() => checkedInput({ categories: ["other"] })).toThrow(Refusal);
    expect(() => checkedInput({ categories: ["dependencies"] })).toThrow(Refusal);
    expect(() => checkedInput({ extra: 1 })).toThrow(Refusal);
    expect(checkedInput({ path: "src", categories: ["code"] })).toEqual({
      path: "src",
      categories: ["code"],
    });
    settings = { maxFindings: 0 };
    await expect(scanned()).rejects.toThrow(/maxFindings/u);
    settings = null;
  });

  it("limits to the requested categories", async () => {
    const result = await scanned({ categories: ["secrets"] });
    const paths = result.matches.map((m) => m.path);
    expect(paths).toContain(".env");
    expect(paths).not.toContain("scripts/install.sh");
  });
});

describe("/security", () => {
  it("publishes a panel grouped by severity, and the button scans again", async () => {
    published.length = 0;
    await consumer.command("occ", scope);
    const first = published[0]?.view.root.children ?? [];
    expect(labels(first)).toEqual(
      expect.arrayContaining([
        "summary",
        "severity:critical",
        "severity:high",
        "advisories",
        "rescan",
      ]),
    );
    const result = await consumer.action({
      occurrenceId: "occ",
      scope,
      nodeId: "rescan",
      value: { kind: "press" },
    } as never);
    expect(result.status).toBe("Scanned again.");
    expect(published).toHaveLength(2);
  });
});
