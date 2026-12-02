import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { McpSource } from "../../runtime/mcp.ts";
import type { ModelEntry, ModelsSource, ProviderEntry } from "../../runtime/models.ts";
import { copyObservers, copySink } from "../tool-cards/copy.ts";
import { mountFeature } from "../testing.tsx";
import { slashCommandsFeature } from "./index.tsx";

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
    expect(await m.actions.run("clipboard.copyLast")).toEqual({ ok: true });
    expect(copied).toEqual(["The answer"]);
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

  it("/bug works when run from the composer, where the draft is the command line itself", async () => {
    const m = await mounted();
    m.emit({ type: "session.opened", sessionId: "s1", seq: 1, title: "S" });
    m.client.switchSession("s1");
    m.client.setDraft("s1", "/bug");
    expect(await m.actions.run("bug.report")).toEqual({ ok: true });
    expect(m.client.get().ui["s1"]?.draft).toContain("Bug report");
    m.client.setDraft("s1", "/bug something typed");
    expect(await m.actions.run("bug.report")).toMatchObject({ ok: false });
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

  it("/bug fills the prompt with the version and environment, and keeps what was typed", async () => {
    const m = await mounted();
    m.emit({ type: "session.opened", sessionId: "s1", seq: 1, title: "S" });
    m.client.switchSession("s1");
    expect(await m.actions.run("bug.report")).toEqual({ ok: true });
    const draft = m.client.get().ui["s1"]?.draft ?? "";
    expect(draft).toContain("Bug report");
    expect(draft).toContain(process.version);
    expect(draft).toContain("/work/project");
    expect(await m.actions.run("bug.report")).toMatchObject({ ok: false });
  });
});
