import { describe, expect, it } from "vitest";
import type {
  PublicParams,
  PublicResult,
} from "../../../../packages/protocol/src/public-session-methods.ts";
import {
  commandRecord,
  delivery,
} from "../../../../apps/sypi/src/features/plugin-views/testing.ts";
import { IDENTITY } from "../testing/plugin-runtime.ts";
import { openPluginSurface, type PluginPort } from "../../../../apps/sypi/src/runtime/plugins.ts";
import { eventually } from "../../../helpers/eventually.ts";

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

  it("recovers when the first subscription is refused instead of staying without plugins", async () => {
    const { fake } = port();
    let refusals = 2;
    const flaky: PluginPort = {
      ...fake,
      subscribeContributions: (params, listener, onReset) => {
        if (refusals-- > 0) return Promise.reject(new Error("runtime still loading"));
        return fake.subscribeContributions(params, listener, onReset);
      },
    };
    const surface = await openPluginSurface(flaky, IDENTITY, () => "p");
    expect(surface.views.records()).toEqual([]);
    await eventually(() =>
      expect(surface.views.records().map((r) => r.registrationId)).toEqual(["plan-plan"]),
    );
    await surface.close();
  });

  it("subscribes again when the runtime asks for a repair, so its commands stay", async () => {
    const { fake } = port();
    const resets: ((error: unknown) => void)[] = [];
    let subscriptions = 0;
    const repairing: PluginPort = {
      ...fake,
      subscribeContributions: (params, listener, onReset) => {
        subscriptions++;
        resets.push(onReset);
        return fake.subscribeContributions(params, listener, onReset);
      },
    };
    const surface = await openPluginSurface(repairing, IDENTITY, () => "p");
    resets[0]?.(new Error("repair"));
    // The commands already known stay until the new read lands.
    expect(surface.views.records().map((r) => r.registrationId)).toEqual(["plan-plan"]);
    await eventually(() => expect(subscriptions).toBe(2));
    await eventually(() =>
      expect(surface.views.records().map((r) => r.registrationId)).toEqual(["plan-plan"]),
    );
    await surface.close();
  });

  it("hands out the same records until the first snapshot lands (a component reads them as a store)", async () => {
    const silent: PluginPort = {
      subscribeContributions: async () => () => Promise.resolve(),
    } as unknown as PluginPort;
    const surface = await openPluginSurface(silent, IDENTITY, () => "p");
    expect(surface.views.records()).toBe(surface.views.records());
    await surface.close();
  });
});
