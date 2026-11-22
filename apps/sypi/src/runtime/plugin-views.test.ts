import { describe, expect, it } from "vitest";
import type {
  PublicParams,
  PublicResult,
} from "../../../../packages/protocol/src/public-session-contract.ts";
import { commandRecord, delivery } from "../features/plugin-views/testing.ts";
import { IDENTITY } from "../testing/plugin-runtime.ts";
import { openPluginSurface, type PluginPort } from "./plugins.ts";

type Replacement = PublicResult<"client.contributions.snapshot">;

/** A port that publishes one view with its binding, one command and one layout choice. */
function port() {
  const shown = delivery({
    root: { kind: "button", nodeId: "go", label: "Go" },
  });
  const records = [commandRecord("plan", "plan")];
  const replacement: Replacement = {
    snapshot: {
      identity: IDENTITY,
      cursor: { streamId: "st", sequence: "1" },
      registryRevision: "r1",
      configRevision: "c1",
      records,
      layout: [{ slot: "left", contents: [], collapsed: false }],
      deliveries: [{ deliveryId: shown.deliveryId, delivery: shown.delivery }],
    },
    viewBindings: shown.binding === undefined ? [] : [shown.binding],
  };
  const sent: PublicParams<"client.view.action">[] = [];
  const invoked: PublicParams<"client.command.invoke">[] = [];
  let attachment = "";
  const fake: PluginPort = {
    subscribeContributions: async (params, listener) => {
      attachment = params.attachmentId;
      listener(replacement);
      return () => Promise.resolve();
    },
    invokePluginCommand: (params) => {
      invoked.push(params);
      return Promise.resolve({ invocationId: "inv" } as PublicResult<"client.command.invoke">);
    },
    pluginViewAction: (params) => {
      sent.push(params);
      return Promise.resolve({} as PublicResult<"client.view.action">);
    },
  };
  return { fake, sent, invoked, attachment: () => attachment, shown };
}

describe("plugin views of the runtime connection", () => {
  it("pairs every published view with the handles the runtime issued for exactly it", async () => {
    const { fake, shown } = port();
    const { views } = await openPluginSurface(fake, IDENTITY, () => "p");
    expect(views.deliveries()).toEqual([
      { deliveryId: "d1", delivery: shown.delivery, binding: shown.binding },
    ]);
    expect(views.records().map((record) => record.registrationId)).toEqual(["plan-plan"]);
    expect(views.layout()).toEqual([{ slot: "left", contents: [], collapsed: false }]);
  });

  it("sends a control's value under the attachment it was delivered to", async () => {
    const { fake, sent, attachment, shown } = port();
    const { views } = await openPluginSurface(fake, IDENTITY, () => "p");
    const handle = shown.binding?.actions[0]?.handle;
    if (handle === null || handle === undefined || shown.delivery.kind === "notification") {
      throw new Error("handle expected");
    }
    const result = await views.action({
      target: shown.delivery.view.target,
      execution: shown.delivery.view.execution,
      scope: shown.delivery.view.scope,
      nodeId: "go",
      ...handle,
      value: { kind: "press" },
    });
    expect(result).toEqual({ ok: true });
    expect(sent[0]).toMatchObject({
      attachmentId: attachment(),
      nodeId: "go",
      actionId: handle.actionId,
    });
  });

  it("runs a package command with the text as its argument, and refuses one it does not offer", async () => {
    const { fake, invoked } = port();
    const { views } = await openPluginSurface(fake, IDENTITY, () => "p");
    expect(await views.run("plan", "plan", "write it")).toEqual({ ok: true });
    expect(invoked[0]?.arguments).toEqual({ text: "write it" });
    expect(await views.run("plan", "plan", undefined)).toEqual({ ok: true });
    expect(invoked[1]?.arguments).toBeNull();
    expect(await views.run("plan", "nothing", undefined)).toEqual({
      ok: false,
      reason: expect.stringContaining("does not offer"),
    });
  });

  it("reports a refused action instead of throwing", async () => {
    const { fake, shown } = port();
    const refusing: PluginPort = {
      ...fake,
      pluginViewAction: () => Promise.reject(new Error("stale-target")),
    };
    const { views } = await openPluginSurface(refusing, IDENTITY, () => "p");
    const handle = shown.binding?.actions[0]?.handle;
    if (handle === null || handle === undefined || shown.delivery.kind === "notification") {
      throw new Error("handle expected");
    }
    expect(
      await views.action({
        target: shown.delivery.view.target,
        execution: shown.delivery.view.execution,
        scope: shown.delivery.view.scope,
        nodeId: "go",
        ...handle,
        value: { kind: "press" },
      }),
    ).toEqual({ ok: false, reason: expect.stringContaining("stale-target") });
  });
});
