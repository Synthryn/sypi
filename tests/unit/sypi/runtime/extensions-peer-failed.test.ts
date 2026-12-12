import { describe, expect, it } from "vitest";
import type { PluginManagementPeer } from "../../../../packages/client/src/plugins.ts";
import { peerExtensions } from "../../../../apps/sypi/src/runtime/extensions-peer.ts";

describe("a package whose process stopped", () => {
  it("lists why the runtime could not keep it running", async () => {
    const identity = {
      origin: "o",
      id: "p",
      name: "P",
      version: "1.0.0",
      description: "d",
    };
    const restarted: string[][] = [];
    const plugins = {
      restartPlugin: (origin: string, id: string) => {
        restarted.push([origin, id]);
        return Promise.resolve({ packages: [] });
      },
      listPlugins: () =>
        Promise.resolve({
          packages: [
            {
              binding: {
                manifest: {
                  identity,
                  permissionMode: "inherit-profile",
                  entry: { kind: "process", command: "node", args: [] },
                  commands: [],
                  tools: [],
                  requestedCapabilities: [],
                  ui: { portable: true, surfaces: [] },
                },
              },
              enabled: true,
              state: "failed",
              remaining: ["stopped 3 times within a minute (plugin exited)"],
              stateData: { namespaces: [], unattributed: false },
            },
          ],
        }),
    } as unknown as PluginManagementPeer;
    const source = peerExtensions({
      plugins,
      contributions: { records: () => [] } as never,
      checkout: undefined,
      policy: () => ({
        enableScope: "project",
        settleMode: "drain",
        purgeOnRemove: false,
      }),
    });
    const listing = await source.list();
    expect(listing).toMatchObject({ ok: true });
    expect(listing.ok && listing.installed[0]?.problem).toBe(
      "the runtime could not keep it running: stopped 3 times within a minute (plugin exited)",
    );
    expect(listing.ok && listing.installed[0]?.failed).toBe(true);
    expect(await source.restart?.("p")).toEqual({ ok: true });
    expect(restarted).toEqual([["o", "p"]]);
  });
});
