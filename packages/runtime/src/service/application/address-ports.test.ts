import { describe, expect, it } from "vitest";
import type { ActivityEvent } from "../../../../protocol/src/event-contract.ts";
import type { McpContextEntry } from "../../../../protocol/src/mcp-context.ts";
import type { ControlObject } from "../../../../protocol/src/session-contract.ts";
import type { AddressRun } from "../../addresses/types.ts";
import { mcpContextDeclarationBinding } from "../../mcp/context-consent.ts";
import type { AuthoritySnapshot } from "../../permissions/grants.ts";
import { AskBroker } from "../../tools/ask.ts";
import type { GrantClaim, GrantEnforcement } from "../grants.ts";
import { mcpAddressPort, settingsChangePort } from "./address-ports.ts";
import type { RuntimeContext } from "./context.ts";

const uri = "file:///project/readme.txt";
const descriptor: ControlObject = { name: "readme", mimeType: "text/plain" };
const entry: McpContextEntry = {
  reference: "ref-1",
  family: "resources",
  target: uri,
  descriptor,
  provenance: {
    serverIdentity: "server-1",
    protocolVersion: "2025-06-18",
    declarationBinding: mcpContextDeclarationBinding(descriptor, "2025-06-18"),
    generation: "1:0",
  },
};
const claim: GrantClaim = { id: "grant-1", current: () => true, revalidate: async () => true };

/** A person at the other end: answers every question the broker puts with `choice`, and keeps what was shown. */
function person(choice: () => string) {
  const events: ActivityEvent[] = [];
  const asks = new AskBroker();
  const sink = (event: ActivityEvent) => {
    events.push(event);
    if (event.kind === "ask.requested")
      asks.answer(event.askId, { selected: [choice()], text: "" });
  };
  return { asks, sink, events };
}

function fakeContext(input: {
  readonly asks: AskBroker;
  readonly sink: ((event: ActivityEvent) => void) | undefined;
  readonly invoked?: string[];
}): RuntimeContext {
  const selected = {
    serverId: "files",
    entry,
    signal: new AbortController().signal,
    current: () => true,
    invoke: async (call: { authorizeInvocation: () => boolean }) => {
      input.invoked?.push(uri);
      return call.authorizeInvocation()
        ? { status: "completed" as const, value: { contents: [{ uri, text: "hello" }] } }
        : { status: "denied" as const };
    },
  };
  return {
    runTools: { sinkFor: () => input.sink, asks: input.asks },
    activeTurns: new Map(),
    mcpConnections: {
      references: () => ({ "mcp:files": "binding" }),
      pageContexts: async () => ({
        profileId: "p",
        serverId: "files",
        binding: "b",
        entries: [entry],
      }),
      selectContext: () => selected,
    },
  } as unknown as RuntimeContext;
}

const authority = {} as AuthoritySnapshot;
const makeRun = (overrides: Partial<AddressRun> = {}, granted = false): AddressRun =>
  ({
    sessionKey: "k",
    sessionId: "s1",
    runId: "run-1",
    scope: {
      identity: { runtimeId: "rt", historyId: "h", sessionId: "s1" },
      clientId: "c",
      submissionId: "sub-1",
    },
    profileId: "p",
    attended: true,
    consent: {
      execution: { profileId: "p", runId: "run-1", generation: "g", configRevision: "rev" },
      authority,
      grants: {
        capture: async () => authority,
        current: () => true,
        snapshotClaim: () => claim,
        match: () => (granted ? claim : undefined),
        approved: async () => claim,
        retained: async () => claim,
      } satisfies GrantEnforcement,
    },
    ...overrides,
  }) as unknown as AddressRun;

describe("MCP resources behind the server's consent", () => {
  it("asks the person, naming the server and the resource, and reads only after they allow it", async () => {
    const { asks, sink, events } = person(() => "Allow");
    const invoked: string[] = [];
    const port = mcpAddressPort(fakeContext({ asks, sink, invoked }));
    expect(await port.read(makeRun(), "files", uri)).toEqual({
      status: "completed",
      contents: [{ uri, text: "hello" }],
    });
    const question = events.find((event) => event.kind === "ask.requested");
    expect(question).toMatchObject({ origin: { id: "files", origin: "MCP server" } });
    expect(JSON.stringify(question)).toContain(uri);
    expect(invoked).toEqual([uri]);
  });

  it("reads nothing when the person denies", async () => {
    const { asks, sink } = person(() => "Deny");
    const invoked: string[] = [];
    const port = mcpAddressPort(fakeContext({ asks, sink, invoked }));
    expect(await port.read(makeRun(), "files", uri)).toMatchObject({
      status: "denied",
      reason: "the user did not allow it",
    });
    expect(invoked).toEqual([]);
  });

  it("refuses without asking when no one is reading the run, or the run has no consent path", async () => {
    const { asks, sink, events } = person(() => "Allow");
    const invoked: string[] = [];
    const port = mcpAddressPort(fakeContext({ asks, sink, invoked }));
    expect(await port.read(makeRun({ attended: false }), "files", uri)).toMatchObject({
      status: "denied",
      reason: expect.stringContaining("no interactive client") as string,
    });
    const { consent: _none, ...withoutConsent } = makeRun();
    expect(await port.read(withoutConsent, "files", uri)).toMatchObject({
      status: "denied",
    });
    expect(events).toEqual([]);
    expect(invoked).toEqual([]);
  });

  it("does not ask again for a read the person already granted", async () => {
    const { asks, sink, events } = person(() => "Deny");
    const port = mcpAddressPort(fakeContext({ asks, sink }));
    expect(await port.read(makeRun({}, true), "files", uri)).toMatchObject({ status: "completed" });
    expect(events).toEqual([]);
  });

  it("lists the connected servers and the resources a server advertises", async () => {
    const { asks, sink } = person(() => "Deny");
    const port = mcpAddressPort(fakeContext({ asks, sink }));
    expect(port.servers(makeRun())).toEqual(["files"]);
    expect(await port.resources(makeRun(), "files")).toEqual([
      { uri, detail: "readme  text/plain" },
    ]);
  });
});

describe("a setting change put to the person", () => {
  const change = { key: "ask.timeoutSeconds", value: "30" };

  it("shows the exact change and maps the three choices", async () => {
    let choice = "Until SyPi restarts";
    const { asks, sink, events } = person(() => choice);
    const port = settingsChangePort(fakeContext({ asks, sink }));
    expect(await port.request(makeRun(), change)).toEqual({ outcome: "session" });
    expect(events.find((event) => event.kind === "ask.requested")).toMatchObject({
      change,
      recommended: ["Decline"],
    });
    choice = "Save to my settings";
    expect(await port.request(makeRun(), change)).toEqual({ outcome: "saved" });
    choice = "Decline";
    expect(await port.request(makeRun(), change)).toMatchObject({ outcome: "declined" });
  });

  it("is refused when nobody can be asked", async () => {
    const { asks, sink } = person(() => "Save to my settings");
    await expect(
      settingsChangePort(fakeContext({ asks, sink })).request(makeRun({ attended: false }), change),
    ).rejects.toThrow(/no interactive client/u);
    await expect(
      settingsChangePort(fakeContext({ asks, sink: undefined })).request(makeRun(), change),
    ).rejects.toThrow(/no interactive client/u);
  });
});
