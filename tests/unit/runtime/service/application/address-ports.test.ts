import { describe, expect, it } from "vitest";
import {
  SETTING_CHANGE_CHOICES,
  type ActivityEvent,
} from "../../../../../packages/protocol/src/event-contract.ts";
import type { McpContextEntry } from "../../../../../packages/protocol/src/mcp-context.ts";
import type { ControlObject } from "../../../../../packages/protocol/src/session-contract.ts";
import type { AddressRun } from "../../../../../packages/runtime/src/addresses/types.ts";
import { mcpContextDeclarationBinding } from "../../../../../packages/runtime/src/mcp/context-consent.ts";
import type { AuthoritySnapshot } from "../../../../../packages/runtime/src/permissions/grants.ts";
import { AskBroker } from "../../../../../packages/runtime/src/tools/ask.ts";
import type {
  GrantClaim,
  GrantEnforcement,
} from "../../../../../packages/runtime/src/service/grants.ts";
import {
  mcpAddressPort,
  settingsChangePort,
} from "../../../../../packages/runtime/src/service/application/address-ports.ts";
import type { RuntimeContext } from "../../../../../packages/runtime/src/service/application/context.ts";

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
const claim: GrantClaim = {
  id: "grant-1",
  current: () => true,
  unrevoked: () => true,
  revalidate: async () => true,
};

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
  /** Pages the server's listing spans (the resource sits on the first); each fetch is recorded. */
  readonly pages?: number;
  readonly fetched?: string[];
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
  const connections = {
    references: () => ({ "mcp:files": "binding" }),
    pageContexts: async (_profile: string, _server: string, cursor?: string) => {
      input.fetched?.push(cursor ?? "first");
      const at = cursor === undefined ? 1 : Number(cursor);
      return {
        profileId: "p",
        serverId: "files",
        binding: "b",
        entries: at === 1 ? [entry] : [],
        ...(at < (input.pages ?? 1) ? { nextCursor: String(at + 1) } : {}),
      };
    },
    selectContext: () => selected,
  };
  return {
    runTools: {
      sinkFor: () => input.sink,
      asks: input.asks,
      addresses: { settingApprovalSeconds: 90 },
    },
    activeTurns: new Map(),
    // As startup builds it: the launch folder's connections, found by its identity.
    launchWorkspace: { identity: "/launch" },
    folderMcp: new Map([["/launch", connections]]),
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
    expect(await port.resources(makeRun(), "files")).toEqual({
      resources: [{ uri, detail: "readme  text/plain" }],
      truncated: false,
    });
  });

  it("reuses one run's listing across reads, and says so when a listing was cut short", async () => {
    const { asks, sink } = person(() => "Allow");
    const fetched: string[] = [];
    const port = mcpAddressPort(fakeContext({ asks, sink, fetched }));
    const run = makeRun({}, true);
    await port.read(run, "files", uri);
    await port.read(run, "files", uri);
    expect(fetched).toEqual(["first"]);
    expect(await port.read(makeRun({}, true), "files", "file:///missing")).toMatchObject({
      reason: "the server does not advertise that resource",
    });

    const long = mcpAddressPort(fakeContext({ asks, sink, pages: 100 }));
    expect((await long.resources(makeRun(), "files")).truncated).toBe(true);
    expect(await long.read(makeRun({}, true), "files", "file:///missing")).toMatchObject({
      status: "unavailable",
      reason: expect.stringContaining("listing truncated") as string,
    });
  });
});

describe("a setting change put to the person", () => {
  const change = { key: "ask.timeoutSeconds", value: "30" };
  const both = { session: true, save: true };

  it("shows the exact change and maps the three choices", async () => {
    let choice: string = SETTING_CHANGE_CHOICES.session;
    const { asks, sink, events } = person(() => choice);
    const port = settingsChangePort(fakeContext({ asks, sink }));
    expect(await port.request(makeRun(), change, both)).toEqual({ outcome: "session" });
    expect(events.find((event) => event.kind === "ask.requested")).toMatchObject({
      change,
      recommended: [SETTING_CHANGE_CHOICES.decline],
    });
    choice = SETTING_CHANGE_CHOICES.save;
    expect(await port.request(makeRun(), change, both)).toEqual({ outcome: "saved" });
    choice = SETTING_CHANGE_CHOICES.decline;
    expect(await port.request(makeRun(), change, both)).toMatchObject({ outcome: "declined" });
  });

  it("offers only the choices that can hold, and waits as long as the user set", async () => {
    const { asks, sink, events } = person(() => SETTING_CHANGE_CHOICES.save);
    const port = settingsChangePort(fakeContext({ asks, sink }));
    const before = Date.now();
    await port.request(makeRun(), change, { session: false, save: true });
    const after = Date.now();
    const question = events.find(
      (event): event is Extract<ActivityEvent, { kind: "ask.requested" }> =>
        event.kind === "ask.requested",
    );
    expect(question).toMatchObject({
      options: [{ label: SETTING_CHANGE_CHOICES.decline }, { label: SETTING_CHANGE_CHOICES.save }],
    });
    // The user's 90 seconds, counted from when the question was put.
    expect(question?.deadline).toBeGreaterThanOrEqual(before + 90_000);
    expect(question?.deadline).toBeLessThanOrEqual(after + 90_000);
  });

  it("is refused when nobody can be asked", async () => {
    const { asks, sink } = person(() => SETTING_CHANGE_CHOICES.save);
    await expect(
      settingsChangePort(fakeContext({ asks, sink })).request(
        makeRun({ attended: false }),
        change,
        both,
      ),
    ).rejects.toThrow(/no interactive client/u);
    await expect(
      settingsChangePort(fakeContext({ asks, sink: undefined })).request(makeRun(), change, both),
    ).rejects.toThrow(/no interactive client/u);
  });

  it("is refused with the reason when the value is too long for a question", async () => {
    const { asks, sink, events } = person(() => SETTING_CHANGE_CHOICES.save);
    const long = { key: change.key, value: "v".repeat(1024) };
    await expect(
      settingsChangePort(fakeContext({ asks, sink })).request(makeRun(), long, both),
    ).rejects.toThrow(/too long to show/u);
    expect(events).toEqual([]);
  });
});
