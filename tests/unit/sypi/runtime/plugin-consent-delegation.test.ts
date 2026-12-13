import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PluginApproval } from "../../../../packages/client/src/remote-profile-peer.ts";
import { SETTINGS } from "../../../../apps/sypi/src/config/definitions.ts";
import { configFrom } from "../../../../apps/sypi/src/config/schema.ts";
import { Settings } from "../../../../apps/sypi/src/config/settings.ts";
import { extensionOptions } from "../../../../apps/sypi/src/runtime/extension-options.ts";
import {
  createPluginConsent,
  delegationPackage,
} from "../../../../apps/sypi/src/runtime/plugin-consent.ts";
import {
  parseCatalogEntry,
  readBundledPackageCatalog,
} from "../../../../packages/runtime/src/plugins/catalog.ts";
import { createStore } from "../../../../apps/sypi/src/state/create-store.ts";

const PIN = {
  id: "subagents",
  origin: "local:sypi-subagents",
  version: "0.1.0",
  provenance: "official",
  description: "",
  source: "",
  manifestSha256: `sha256:${"1".repeat(64)}`,
  artifactSha256: `sha256:${"2".repeat(64)}`,
} as const;

const request = (id: string, toolId = "delegate-tool", everyCall = false): PluginApproval =>
  ({
    approvalId: id,
    binding: `binding-${id}`,
    occurrenceId: `occ-${id}`,
    actionId: "tool.invoke",
    actionRevision: "1",
    operation: JSON.stringify({
      kind: "tool.invoke",
      toolId,
      revision: "r1",
      description: "Spawn and await one role child",
      arguments: { role: "scout", task: "Find the greeting" },
      ...(everyCall ? { everyCall: true } : {}),
    }),
    execution: { profileId: "p", runId: "r", generation: "g", configRevision: "c" },
    selector: {
      family: "plugin",
      origin: "local:sypi-subagents",
      packageId: "subagents",
      digest: PIN.artifactSha256,
      capability: "tool.invoke",
      namespace: "ns",
      targetId: toolId,
      destinationId: "none",
      revision: "r1",
    },
  }) as unknown as PluginApproval;

const withSelector = (id: string, change: object): PluginApproval => {
  const base = request(id) as unknown as { selector: object };
  return { ...base, selector: { ...base.selector, ...change } } as unknown as PluginApproval;
};

const settle = () => new Promise<void>((done) => setImmediate(done));
const decisions = (decided: unknown[][]) =>
  decided.map(([value, decision]) => [(value as PluginApproval).approvalId, decision]);

function setup(autoApprove?: () => boolean, rejectDecide = false, pin: typeof PIN | null = PIN) {
  let ask: ((value: PluginApproval) => void) | undefined;
  const decided: unknown[][] = [];
  const peer = {
    onPluginApproval: (listener: (value: PluginApproval) => void) => {
      ask = listener;
      return () => undefined;
    },
    decidePluginApproval: async (...args: unknown[]) => {
      decided.push(args);
      if (rejectDecide) throw new Error("the runtime refused");
    },
  };
  const consent = createPluginConsent({
    connection: { onFrame: () => () => undefined },
    peer: peer as never,
    sessionId: () => "s1",
    changed: () => undefined,
    autoApprove,
    delegationPin: pin ?? undefined,
  });
  return { consent, decided, ask: (value: PluginApproval) => ask?.(value) };
}

describe("skip approval for delegation", () => {
  it("answers allow-once without showing the dock for the four delegation tools", async () => {
    const { consent, ask, decided } = setup(() => true);
    const tools = ["delegate-tool", "agent-message", "agent-revive", "agent-collect"];
    tools.forEach((tool, index) => ask(request(`a${index}`, tool)));
    await settle();
    expect(decisions(decided)).toEqual(tools.map((_, index) => [`a${index}`, "allow-once"]));
    expect(consent.waiting()).toEqual({});
  });

  it("still asks for delegate-apply and for an every-call tool, but not for the plain tool", async () => {
    const { consent, ask, decided } = setup(() => true);
    ask(request("apply", "delegate-apply"));
    ask(request("every", "delegate-tool", true));
    ask(request("plain", "delegate-tool"));
    await settle();
    expect(decisions(decided)).toEqual([["plain", "allow-once"]]);
    expect(Object.keys(consent.waiting())).toEqual(["apply", "every"]);
  });

  it("asks for another package's tool of the same id, another origin and another capability", async () => {
    const { consent, ask, decided } = setup(() => true);
    ask(withSelector("pkg", { packageId: "other" }));
    ask(withSelector("origin", { origin: "local:other" }));
    ask(withSelector("cap", { capability: "network.request" }));
    await settle();
    expect(decided).toEqual([]);
    expect(Object.keys(consent.waiting())).toEqual(["pkg", "origin", "cap"]);
  });

  it("asks for a package with the official origin, id and tools but another digest or no catalog pin", async () => {
    const { consent, ask, decided } = setup(() => true);
    ask(withSelector("forged", { digest: `sha256:${"3".repeat(64)}` }));
    await settle();
    expect(decided).toEqual([]);
    expect(consent.owns("forged")).toBe(true);
    const unpinned = setup(() => true, false, null);
    unpinned.ask(request("none"));
    await settle();
    expect(unpinned.decided).toEqual([]);
    expect(unpinned.consent.owns("none")).toBe(true);
  });

  it("reads the setting on each request, so turning it off asks again", async () => {
    let on = true;
    const { consent, ask, decided } = setup(() => on);
    ask(request("a1"));
    on = false;
    ask(request("a2"));
    await settle();
    expect(decisions(decided)).toEqual([["a1", "allow-once"]]);
    expect(consent.owns("a2")).toBe(true);
  });

  it("asks when the setting is not given", async () => {
    const { consent, ask, decided } = setup();
    ask(request("a1"));
    await settle();
    expect(decided).toEqual([]);
    expect(consent.owns("a1")).toBe(true);
  });

  it("keeps a request the runtime refused to answer in the dock", async () => {
    const { consent, ask } = setup(() => true, true);
    ask(request("a1"));
    await settle();
    expect(consent.owns("a1")).toBe(true);
  });
});

describe("the autoApprove setting", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  it("is off unless the person turns it on, and follows a later change", () => {
    const home = mkdtempSync(join(tmpdir(), "sypi-autoapprove-"));
    roots.push(home);
    mkdirSync(join(home, "config"), { recursive: true });
    const read = () => configFrom(new Settings({ registry: SETTINGS, home }), home);
    expect(extensionOptions(createStore(read())).autoApprove?.()).toBe(false);
    writeFileSync(join(home, "config", "a.toml"), "[subagents]\nautoApprove = true\n");
    const store = createStore(read());
    const options = extensionOptions(store);
    expect(options.autoApprove?.()).toBe(true);
    writeFileSync(join(home, "config", "a.toml"), "[subagents]\nautoApprove = false\n");
    store.set(read());
    expect(options.autoApprove?.()).toBe(false);
  });
});

describe("the delegation package", () => {
  const entry = (change: object) =>
    parseCatalogEntry({ ...PIN, description: "d", source: "https://x.test/", ...change });

  it("is the official package that declares delegation, not one found by its id", () => {
    const declared = entry({ id: "helpers", delegation: true });
    expect(delegationPackage([entry({}), declared])).toBe(declared);
    expect(delegationPackage([entry({})])).toBeUndefined();
  });

  it("is never a community package, even one that declares delegation", () => {
    expect(
      delegationPackage([entry({ provenance: "community", delegation: true })]),
    ).toBeUndefined();
  });

  it("is declared only as true in a catalog entry", () => {
    expect(() => entry({ delegation: "yes" })).toThrow("Invalid catalog package");
  });

  it("is the bundled subagents package", () => {
    expect(delegationPackage(readBundledPackageCatalog().packages)?.id).toBe("subagents");
  });
});
