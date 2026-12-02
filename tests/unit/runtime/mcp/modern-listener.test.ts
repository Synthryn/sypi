import { expect, it } from "vitest";
import { httpRevisionFixture } from "../../../fixtures/mcp-revisions.mjs";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { prepareModernHttpGeneration } from "../../../../packages/runtime/src/mcp/modern-http-generation.ts";
import { ModernContextCatalogue } from "../../../../packages/runtime/src/mcp/modern-context-catalogue.ts";
import { ModernToolCatalogue } from "../../../../packages/runtime/src/mcp/modern-tool-catalogue.ts";
import { listenModernMcp } from "../../../../packages/runtime/src/mcp/modern-listener.ts";

it("modern negotiated listening invalidates scoped caches and closes on disable", async () => {
  const peer = await httpRevisionFixture("2026-07-28", {
    capabilities: {
      tools: { listChanged: true },
      prompts: { listChanged: true },
      resources: { listChanged: true, subscribe: true },
    },
    contextReply(message) {
      if (message["method"] === "resources/list")
        return { resources: [{ uri: "file:///watched", name: "Watched" }] };
      if (message["method"] === "prompts/list") return { prompts: [{ name: "review" }] };
      return undefined;
    },
  });
  const controller = new AbortController();
  let enabled = true;
  let stop: (() => void) | undefined;
  try {
    const generation = await prepareModernHttpGeneration({
      endpoint: peer.endpoint,
      protocolVersion: "2026-07-28",
      clientInfo: { name: "SyPi", version: "test" },
      fetch: (url, init) => fetch(url, init),
      signal: controller.signal,
      isCurrentAuthority: () => enabled,
      limits: {
        maxResponseBytes: 100_000,
        maxSseEventBytes: 100_000,
        maxSseLineBytes: 50_000,
        maxQueuedFrames: 16,
        maxQueuedBytes: 200_000,
        maxReceivedFrames: 300,
        maxReceivedBytes: 400_000,
        maxActiveRequests: 1,
        maxLifetimeMs: 10_000,
      },
    });
    const scope = {
      source: "peer",
      context: "profile",
      account: "user",
      version: "2026-07-28",
      generation: "generation-1",
      enabled: true,
      signal: controller.signal,
      isCurrentAuthority: () => enabled,
    };
    const contexts = new ModernContextCatalogue(generation, scope);
    const tools = new ModernToolCatalogue(generation, scope);
    const resources = await contexts.refreshContext("resources");
    const prompts = await contexts.refreshContext("prompts");
    let notified!: () => void;
    let observed = new Promise<void>((resolve) => {
      notified = resolve;
    });
    const failures: string[] = [];
    stop = await listenModernMcp({
      generation,
      resources: ["file:///watched"],
      signal: controller.signal,
      current: () => enabled,
      notification(method) {
        if (method === "notifications/tools/list_changed") tools.invalidate();
        else
          contexts.invalidate(
            method === "notifications/prompts/list_changed" ? "prompts" : "resources",
          );
        notified();
      },
      unavailable: () => {
        failures.push("unavailable");
      },
    });
    expect(peer.messages.map((message) => (message as ControlObject)["method"])).toEqual([
      "server/discover",
      "tools/list",
      "resources/list",
      "prompts/list",
      "subscriptions/listen",
    ]);
    expect((peer.messages.at(-1) as ControlObject)["params"]).toMatchObject({
      notifications: {
        toolsListChanged: true,
        promptsListChanged: true,
        resourcesListChanged: true,
        resourceSubscriptions: ["file:///watched"],
      },
    });
    peer.notify("notifications/resources/updated", { uri: "file:///watched" });
    await observed;
    expect(contexts.contextEntries("resources")).toBeUndefined();
    expect(contexts.contextEntries("prompts")).toBe(prompts);
    const resource = resources[0];
    if (!resource) throw new Error("Missing watched resource");
    expect(
      await contexts.invokeContext({
        entry: resource,
        arguments: {},
        authorizeInvocation: () => true,
      }),
    ).toEqual({ status: "denied" });
    const replacement = await contexts.refreshContext("resources");
    expect(replacement[0]?.provenance.catalogueRevision).not.toBe(
      resources[0]?.provenance.catalogueRevision,
    );
    observed = new Promise<void>((resolve) => {
      notified = resolve;
    });
    peer.notify("notifications/prompts/list_changed");
    await observed;
    expect(contexts.contextEntries("prompts")).toBeUndefined();
    expect(contexts.contextEntries("resources")).toBe(replacement);
    observed = new Promise<void>((resolve) => {
      notified = resolve;
    });
    peer.notify("notifications/tools/list_changed");
    await observed;
    expect(tools.entries).toBeUndefined();
    enabled = false;
    controller.abort();
    await peer.waitForListeners(0);
    peer.notify("notifications/resources/updated", { uri: "file:///watched" });
    expect(failures).toEqual([]);
    expect(
      peer.messages.filter(
        (message) => (message as ControlObject)["method"] === "subscriptions/listen",
      ),
    ).toHaveLength(1);
  } finally {
    stop?.();
    controller.abort();
    await peer.close();
  }
}, 6000);
