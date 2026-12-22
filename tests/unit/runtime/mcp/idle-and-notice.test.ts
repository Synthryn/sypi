import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import { object } from "../../../helpers/service-provider-rpc.ts";
import { McpConnectionRuntime } from "../../../../packages/runtime/src/mcp/connection-runtime.ts";
import { batchNotifications } from "../../../../packages/runtime/src/mcp/notification-batch.ts";
import {
  McpSettingsStore,
  resolveEffectiveMcpSettings,
} from "../../../../packages/runtime/src/mcp/settings.ts";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(() => vi.useRealTimers());

async function setup(idleStopMinutes: number) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-mcp-idle-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { mode: 0o700 });
  const options: { instructions?: string } = { instructions: "Use A." };
  const version = "2026-07-28";
  const peer = await httpRevisionFixture(version, options);
  const settings = new McpSettingsStore({
    rootDirectory: join(root, "state"),
    workspaceDirectory: workspace,
  });
  settings.set({ scope: "profile", workspaceIdentity: workspace, profileId: "p" }, 0, {
    id: "peer",
    name: "Peer",
    enabled: true,
    transport: { kind: "remote", url: peer.endpoint, protocolVersion: version },
  });
  const runtime = new McpConnectionRuntime({
    workspaceIdentity: workspace,
    settings: (id) => resolveEffectiveMcpSettings(settings.read(), workspace, id),
    launch: () => Promise.reject(new Error("no launch")),
    idleStopMinutes: () => idleStopMinutes,
  });
  const state = () => runtime.status("p")[0]?.status;
  return {
    runtime,
    peer,
    options,
    state,
    close: async () => {
      await runtime.close();
      await peer.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

it("an unused server is stopped after the idle window and wake starts it again", async () => {
  const f = await setup(1);
  try {
    await f.runtime.connect("p", "peer", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(f.state()).toBe("connected");
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.state()).not.toBe("connected");
    expect(f.runtime.instructions("p")).toBe("");
    await f.runtime.wake("p");
    expect(f.state()).toBe("connected");
    expect(f.runtime.instructions("p")).toContain("Use A.");
  } finally {
    await f.close();
  }
});

it("an idle window of 0 never stops a server", async () => {
  const f = await setup(0);
  try {
    await f.runtime.connect("p", "peer", new AbortController().signal);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000);
    expect(f.state()).toBe("connected");
  } finally {
    await f.close();
  }
});

it("use keeps a server connected past the idle window", async () => {
  const f = await setup(1);
  try {
    await f.runtime.connect("p", "peer", new AbortController().signal);
    for (let i = 0; i < 4; i += 1) {
      await vi.advanceTimersByTimeAsync(40_000);
      await f.runtime.wake("p");
    }
    expect(f.state()).toBe("connected");
    // wake() restarts a stopped server, so only a single discovery shows it never stopped.
    expect(
      f.peer.messages.filter((message) => object(message)["method"] === "server/discover"),
    ).toHaveLength(1);
  } finally {
    await f.close();
  }
});

it("the notice appears only when instructions changed or were withdrawn, and an idle stop is neither", async () => {
  const f = await setup(1);
  try {
    await f.runtime.connect("p", "peer", new AbortController().signal);
    expect(f.runtime.instructionsNotice("p")).toBe("");
    expect(f.runtime.instructionsNotice("p")).toBe("");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.state()).not.toBe("connected");
    await f.runtime.wake("p");
    expect(f.runtime.instructionsNotice("p")).toBe("");
    await f.runtime.disconnect("p", "peer");
    f.options.instructions = "Use B.";
    await f.runtime.connect("p", "peer", new AbortController().signal);
    const changed = f.runtime.instructionsNotice("p");
    expect(changed).toContain('changed for ["peer"]');
    expect(changed).toContain("unverified");
    expect(changed).not.toContain("Use B.");
    expect(f.runtime.instructionsNotice("p")).toBe("");
    await f.runtime.disconnect("p", "peer");
    expect(f.runtime.instructionsNotice("p")).toContain('withdrawn for ["peer"]');
    expect(f.runtime.instructionsNotice("p")).toBe("");
  } finally {
    await f.close();
  }
});

it("a burst of notifications is acted on once per method; 0 acts on each", () => {
  const seen: (readonly string[])[] = [];
  const batch = batchNotifications(40, (methods) => seen.push(methods));
  for (const m of ["a", "a", "b", "a"]) batch.push(m);
  expect(seen).toEqual([]);
  vi.advanceTimersByTime(40);
  expect(seen).toEqual([["a", "b"]]);
  batch.push("c");
  batch.cancel();
  vi.advanceTimersByTime(100);
  expect(seen).toHaveLength(1);
  const direct: (readonly string[])[] = [];
  const each = batchNotifications(0, (methods) => direct.push(methods));
  each.push("x");
  each.push("x");
  expect(direct).toEqual([["x"], ["x"]]);
});
