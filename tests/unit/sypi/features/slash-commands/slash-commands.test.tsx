import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { McpSource } from "../../../../../apps/sypi/src/runtime/mcp.ts";
import type {
  ModelEntry,
  ModelsSource,
  ProviderEntry,
} from "../../../../../apps/sypi/src/runtime/models.ts";
import { copyObservers, copySink } from "../../../../../apps/sypi/src/features/tool-cards/copy.ts";
import { mountFeature } from "../testing.tsx";
import { slashCommandsFeature } from "../../../../../apps/sypi/src/features/slash-commands/index.tsx";

const entry: ModelEntry = {
  key: "cred-1:m1",
  credentialId: "cred-1",
  provider: "acme",
  providerLabel: "Acme",
  billing: "API billing",
  model: "m1",
  name: "M1",
  contextWindow: null,
  maxOutputTokens: null,
  tools: null,
  vision: null,
  efforts: [],
  thinking: [],
  pricing: null,
};
const provider: ProviderEntry = {
  id: "acme",
  flow: "api-key",
  label: "Acme",
  requires: [],
  secretOptional: false,
  accounts: [{ credentialId: "cred-1", accountId: "work", model: "m1", billing: "API billing" }],
};

const refused = () => Promise.resolve({ ok: false as const, reason: "no" });

function fakeModels(): ModelsSource {
  return {
    current: () => Promise.resolve("m1"),
    models: () =>
      Promise.resolve({
        ok: true,
        models: [entry],
        current: entry.key,
        failures: [],
      }),
    select: refused,
    saveAsDefault: refused,
    refs: refused,
    controls: () => Promise.resolve(undefined),
    providers: () =>
      Promise.resolve({ ok: true, providers: [provider], storageWarning: undefined }),
    begin: refused,
    finish: refused,
    cancel: refused,
    apiKey: refused,
    signOut: () => Promise.resolve({ ok: true }),
  };
}
const mcp: McpSource = {
  list: () => Promise.resolve({ ok: true, servers: [] }),
} as unknown as McpSource;

let unmount: (() => Promise<void>) | undefined;
afterEach(async () => {
  await unmount?.();
  unmount = undefined;
  copySink.current = undefined;
});

async function mounted() {
  const m = await mountFeature(slashCommandsFeature({ models: fakeModels(), mcp }), ["palette"]);
  unmount = () => m.view.unmount();
  return m;
}

const block = (seq: number, messageId: string, text: string) => ({
  type: "block.delta" as const,
  sessionId: "s1",
  seq,
  messageId,
  blockId: `b-${messageId}`,
  text,
});
const message = (seq: number, messageId: string, role: "user" | "assistant") => ({
  type: "message.started" as const,
  sessionId: "s1",
  seq,
  messageId,
  role,
});

describe("familiar slash commands", () => {
  it("/copy puts the last assistant reply on the clipboard and refuses with none", async () => {
    const m = await mounted();
    const copied: string[] = [];
    copySink.current = (text) => copied.push(text);
    const stop = copyObservers.add(() => undefined);
    m.emit(
      { type: "session.opened", sessionId: "s1", seq: 1, title: "S" },
      {
        type: "message.started",
        sessionId: "s1",
        seq: 2,
        messageId: "assistant-1",
        role: "assistant",
      },
      {
        type: "block.delta",
        sessionId: "s1",
        seq: 3,
        messageId: "assistant-1",
        blockId: "b1",
        text: "The **answer**",
      },
    );
    m.client.switchSession("s1");
    await m.settle();
    expect(await m.actions.run("clipboard.copyLast", "last")).toEqual({ ok: true });
    expect(copied).toEqual(["The answer"]);
    stop();
  });

  it("/copy lists a snippet of each reply to pick and /copy n copies reply n directly", async () => {
    const m = await mounted();
    const copied: string[] = [];
    copySink.current = (text) => copied.push(text);
    const stop = copyObservers.add(() => undefined);
    m.emit(
      { type: "session.opened", sessionId: "s1", seq: 1, title: "S" },
      message(2, "a1", "assistant"),
      block(3, "a1", "first reply"),
      message(4, "u1", "user"),
      block(5, "u1", "ask"),
      message(6, "a2", "assistant"),
      block(7, "a2", "second reply"),
    );
    m.client.switchSession("s1");
    await m.settle();
    expect(await m.actions.run("clipboard.copyLast")).toEqual({ ok: true });
    await m.settle();
    const frame = m.view.frame();
    expect(frame).toContain("first reply");
    expect(frame).toContain("second reply");
    expect(copied).toEqual([]);
    expect(await m.actions.run("clipboard.copyLast", "1")).toEqual({ ok: true });
    expect(copied).toEqual(["first reply"]);
    expect(await m.actions.run("clipboard.copyLast", "3")).toEqual({
      ok: false,
      reason: "There is no reply 3; this session has 2.",
    });
    stop();
  });

  it("/copy code copies the last reply's code as written and says which blocks there are", async () => {
    const m = await mounted();
    const copied: string[] = [];
    copySink.current = (text) => copied.push(text);
    const stop = copyObservers.add(() => undefined);
    m.emit(
      { type: "session.opened", sessionId: "s1", seq: 1, title: "S" },
      message(2, "a1", "assistant"),
      block(3, "a1", "Clean:\n\n```sh\nrm -rf **/dist **/build\n```\n\nThen:\n\n```sh\nmake\n```"),
    );
    m.client.switchSession("s1");
    await m.settle();
    expect(await m.actions.run("clipboard.copyLast", "code 1")).toEqual({ ok: true });
    expect(await m.actions.run("clipboard.copyLast", "code")).toEqual({ ok: true });
    expect(await m.actions.run("clipboard.copyCode")).toEqual({ ok: true });
    expect(copied).toEqual(["rm -rf **/dist **/build", "make", "make"]);
    expect(await m.actions.run("clipboard.copyLast", "code 3")).toEqual({
      ok: false,
      reason: "There is no code block 3; the last reply has 2.",
    });
    m.emit(message(4, "a2", "assistant"), block(5, "a2", "no code here"));
    await m.settle();
    expect(await m.actions.run("clipboard.copyCode")).toEqual({
      ok: false,
      reason: "The last reply has no code block.",
    });
    stop();
  });

  it("clipboard.copyPrompt copies the last message of the user's, not the reply after it", async () => {
    const m = await mounted();
    const copied: string[] = [];
    copySink.current = (text) => copied.push(text);
    const stop = copyObservers.add(() => undefined);
    m.emit(
      { type: "session.opened", sessionId: "s1", seq: 1, title: "S" },
      message(2, "u1", "user"),
      block(3, "u1", "first ask"),
      message(4, "a1", "assistant"),
      block(5, "a1", "reply"),
      message(6, "u2", "user"),
      block(7, "u2", "second ask"),
      message(8, "a2", "assistant"),
      block(9, "a2", "another reply"),
    );
    m.client.switchSession("s1");
    await m.settle();
    expect(await m.actions.run("clipboard.copyPrompt")).toEqual({ ok: true });
    expect(copied).toEqual(["second ask"]);
    stop();
  });

  it("/status shows version, runtime, provider, model, profile, workspace and connections", async () => {
    const m = await mounted();
    await m.actions.run("status.open");
    await m.settle();
    const frame = m.view.frame();
    for (const text of [
      "Status",
      "Version",
      "Runtime",
      "Acme",
      "m1",
      "Default",
      "/work/project",
      "1 accounts, 0 MCP servers",
    ])
      expect(frame, text).toContain(text);
  });

  it("/status holds its rows as a card on a phone instead of filling the screen", async () => {
    const m = await mountFeature(slashCommandsFeature({ models: fakeModels(), mcp }), ["palette"], {
      columns: 45,
      rows: 60,
    });
    unmount = () => m.view.unmount();
    await m.actions.run("status.open");
    await m.settle();
    const lines = m.view.frame().split("\n");
    const first = lines.findIndex((line) => line.includes("Status"));
    const last = lines.findLastIndex((line) => line.includes("1 accounts"));
    expect(first).toBeGreaterThan(5);
    expect(last).toBeLessThan(54);
  });

  it("/status names the real version of the package, not unknown", async () => {
    const root = JSON.parse(
      readFileSync(new URL("../../../../../package.json", import.meta.url), "utf8"),
    ) as { version: string };
    const m = await mounted();
    await m.actions.run("status.open");
    await m.settle();
    expect(m.view.frame()).toContain(root.version);
  });

  it("/bug opens a sheet with the environment filled in, Escape closes it and the prompt is untouched", async () => {
    const m = await mounted();
    m.emit({ type: "session.opened", sessionId: "s1", seq: 1, title: "S" });
    m.client.switchSession("s1");
    m.client.setDraft("s1", "half-written message");
    expect(await m.actions.run("bug.report")).toEqual({ ok: true });
    await m.settle();
    const frame = m.view.frame();
    for (const text of [
      "Bug report",
      "What happened",
      "What I expected",
      process.version,
      "/work/project",
    ])
      expect(frame, text).toContain(text);
    await m.view.user.keyboard("{Escape}");
    await m.settle();
    expect(m.view.frame()).not.toContain("What happened");
    expect(m.client.get().ui["s1"]?.draft).toBe("half-written message");
  });
});
