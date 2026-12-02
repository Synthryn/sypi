import { describe, expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { Journal } from "../../../../packages/runtime/src/storage/journal.ts";
import { writeAddress } from "../../../../packages/runtime/src/addresses/execute.ts";
import {
  mcpKind,
  type McpPort,
  type McpReadResult,
} from "../../../../packages/runtime/src/addresses/kinds-mcp.ts";
import { replyKind } from "../../../../packages/runtime/src/addresses/kinds-reply.ts";
import {
  settingsKind,
  type SettingChangeVerdict,
} from "../../../../packages/runtime/src/addresses/kinds-settings.ts";
import { AddressRuntime } from "../../../../packages/runtime/src/addresses/runtime.ts";
import { AddressError, type AddressRun } from "../../../../packages/runtime/src/addresses/types.ts";

const makeRun = (overrides: Partial<AddressRun> = {}): AddressRun => ({
  sessionKey: "key",
  sessionId: "s1",
  runId: "run-1",
  profileId: "p",
  scope: {} as AddressRun["scope"],
  profile: {} as AddressRun["profile"],
  configRevision: "rev",
  writes: false,
  workspaceRoot: "/tmp",
  workspaceReadable: false,
  settings: [
    {
      key: "ask.timeoutSeconds",
      value: "0",
      source: "client settings",
      catalog: {
        id: "ask.timeoutSeconds",
        type: "integer",
        description: "Seconds a question waits.",
        sensitive: false,
        value: "0",
        min: 0,
        max: 3600,
        live: true,
        global: true,
      },
    },
  ],
  skills: [],
  rules: async () => undefined,
  outputs: { list: async () => [], read: async () => undefined },
  attended: true,
  ...overrides,
});

describe("@reply", () => {
  const router = new AddressRuntime([replyKind(() => 2)]);

  it("posts without the model-writes setting and keeps the text with the call for the transcript", async () => {
    const intents: ControlObject[] = [];
    const journal = {
      recordIntent: async (_scope: unknown, _id: string, operation: ControlObject) => {
        intents.push(operation);
        return { created: true, effect: undefined };
      },
      recordResult: async () => ({ created: true }),
    } as unknown as Journal;
    const result = await writeAddress(
      { runtime: router, run: makeRun({ writes: false }), journal, scope: {} as never },
      { callId: "c1", path: "@reply", mode: "create", content: "**Halfway** there" },
      async () => ({ status: "rejected", reason: "not a file" }),
    );
    expect(result).toMatchObject({ status: "completed", operation: "write" });
    expect(intents[0]).toMatchObject({ address: "@reply", reply: "**Halfway** there" });
    expect(router.describe(makeRun()).find((row) => row.kind === "reply")?.writable).toBe(true);
  });

  it("is refused for a subagent and for a run no one is reading, and says where the text goes instead", async () => {
    await expect(
      router.write(makeRun({ parentRunId: "run-0" }), "@reply", "hi", "create"),
    ).rejects.toThrow(/subagent/u);
    await expect(
      router.write(makeRun({ attended: false }), "@reply", "hi", "create"),
    ).rejects.toThrow(/final answer/u);
  });

  it("limits replies a minute per run, and the setting can turn them off", async () => {
    const run = makeRun({ runId: "busy" });
    await router.write(run, "@reply", "one", "create");
    await router.write(run, "@reply", "two", "create");
    await expect(router.write(run, "@reply", "three", "create")).rejects.toThrow(
      /at most 2 replies/u,
    );
    // Another run has its own allowance.
    await router.write(makeRun({ runId: "calm" }), "@reply", "one", "create");
    await expect(
      new AddressRuntime([replyKind(() => 0)]).write(run, "@reply", "x", "create"),
    ).rejects.toThrow(/turned mid-task replies off/u);
  });

  it("refuses an empty reply and one over 64 KiB", async () => {
    await expect(router.write(makeRun({ runId: "e" }), "@reply", "  ", "create")).rejects.toThrow(
      AddressError,
    );
    await expect(
      router.write(makeRun({ runId: "big" }), "@reply", "x".repeat(64 * 1024 + 1), "create"),
    ).rejects.toThrow(/at most 65536 bytes/u);
  });

  it("stays the only write the read-only setting lets through, besides a settings proposal its own switch allows", async () => {
    await expect(
      new AddressRuntime([
        replyKind(() => 2),
        settingsKind({ maxValueChars: () => 512, request: async () => ({ outcome: "saved" }) }),
      ]).write(makeRun({ writes: false }), "@settings/ask.timeoutSeconds", "5", "create"),
    ).rejects.toThrow(/settings changes are off/u);
  });
});

describe("@mcp", () => {
  const uri = "file:///project/readme.txt?rev=2";
  const reads: McpReadResult[] = [];
  const port: McpPort = {
    servers: () => ["files"],
    resources: async () => ({
      resources: [{ uri, detail: "readme  text/plain" }],
      truncated: false,
    }),
    read: async () => reads.shift() ?? { status: "denied", reason: "no consent" },
  };
  const router = new AddressRuntime([mcpKind(port)]);
  const address = `@mcp/files/${encodeURIComponent(uri)}`;

  it("lists servers and their resources with opaque percent-encoded selectors", async () => {
    expect(await router.read(makeRun(), "@mcp")).toContain("@mcp/files");
    const listing = await router.read(makeRun(), "@mcp/files");
    expect(listing).toContain(encodeURIComponent(uri));
    expect(listing).toContain("readme  text/plain");
  });

  it("reads a resource only when the server's consent allows it", async () => {
    await expect(router.read(makeRun(), address)).rejects.toThrow(/refused: no consent/u);
    reads.push({ status: "completed", contents: [{ uri, text: "line one\nline two" }] });
    expect(await router.read(makeRun(), address)).toBe("line one\nline two");
    reads.push({ status: "completed", contents: [{ uri, text: "line one\nline two" }] });
    expect(await router.read(makeRun(), `${address}:2`)).toBe("line two");
  });

  it("summarises binary content and refuses a raw uri that would read as address syntax", async () => {
    reads.push({
      status: "completed",
      contents: [{ uri, mimeType: "image/png", blob: "AAAA".repeat(100) }],
    });
    expect(await router.read(makeRun(), address)).toBe(
      "[binary content: image/png, about 300 bytes; not shown]",
    );
    await expect(router.read(makeRun(), "@mcp/files/file:///project/x.txt")).rejects.toThrow(
      /percent-encode/u,
    );
    await expect(router.read(makeRun(), "@mcp/other/x")).rejects.toThrow(/not a connected/u);
  });

  it("is not offered when the runtime holds no MCP connections", () => {
    const bare = new AddressRuntime([mcpKind(undefined)]);
    expect(bare.describe(makeRun()).map((row) => row.kind)).toEqual([]);
  });
});

describe("@settings write", () => {
  const asked: { key: string; value: string }[] = [];
  let verdict: SettingChangeVerdict = { outcome: "session" };
  const router = new AddressRuntime([
    settingsKind({
      maxValueChars: () => 512,
      request: async (_run, change) => {
        asked.push(change);
        return verdict;
      },
    }),
  ]);
  const writing = makeRun({ writes: true, settingsWrites: true });

  it("puts the exact key and value to the person and reports what they chose", async () => {
    verdict = { outcome: "session" };
    expect(await router.write(writing, "@settings/ask.timeoutSeconds", " 30 ", "create")).toContain(
      "until SyPi restarts",
    );
    verdict = { outcome: "saved" };
    expect(await router.write(writing, "@settings/ask.timeoutSeconds", "45", "create")).toContain(
      "saved to the user's settings",
    );
    expect(asked).toEqual([
      { key: "ask.timeoutSeconds", value: "30" },
      { key: "ask.timeoutSeconds", value: "45" },
    ]);
  });

  it("changes nothing when the person declines", async () => {
    verdict = { outcome: "declined", reason: "not now" };
    await expect(
      router.write(writing, "@settings/ask.timeoutSeconds", "5", "create"),
    ).rejects.toThrow(/declined the change: not now/u);
  });

  it("refuses credentials, protections and every key without asking anyone", async () => {
    asked.length = 0;
    for (const key of [
      "context.apiToken",
      "addresses.modelWrites",
      "approvals.unattendedMinutes",
      "panes.programs",
      "runtime.allowFiles",
      "runtime.allowFileWrites",
      "runtime.allowCommands",
      "runtime.commandApproval",
      "diagrams.mmdcSandbox",
      "diagrams.mmdcPath",
      "mcp.confirmRemove",
      "notifications.ntfyUrl",
      "redaction.patterns",
    ])
      await expect(router.write(writing, `@settings/${key}`, "x", "create")).rejects.toThrow(
        /only the user can change it/u,
      );
    expect(asked).toEqual([]);
  });

  it("is refused with no interactive client, for a subagent and with settings changes off", async () => {
    asked.length = 0;
    await expect(
      router.write(
        makeRun({ writes: true, settingsWrites: true, attended: false }),
        "@settings/ask.timeoutSeconds",
        "false",
        "create",
      ),
    ).rejects.toThrow(/no interactive client/u);
    await expect(
      router.write(
        makeRun({ writes: true, settingsWrites: false }),
        "@settings/ask.timeoutSeconds",
        "false",
        "create",
      ),
    ).rejects.toThrow(/settings changes are off/u);
    expect(asked).toEqual([]);
  });

  it("takes one non-empty line and no more", async () => {
    for (const value of ["", "a\nb", "x".repeat(513)])
      await expect(
        router.write(writing, "@settings/ask.timeoutSeconds", value, "create"),
      ).rejects.toThrow(AddressError);
  });
});
