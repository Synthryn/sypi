import { afterEach, describe, expect, it } from "vitest";
import {
  createClientExtensions,
  type ClientExtensions,
} from "../../../../apps/sypi/src/client-extensions/manager.ts";
import { pageActionId } from "../../../../apps/sypi/src/client-extensions/pages.ts";
import type { InstalledExtension } from "../../../../apps/sypi/src/runtime/extensions.ts";
import type { RuntimeControl } from "../../../../apps/sypi/src/runtime/control.ts";
import { mountFeature } from "../features/testing.tsx";

const surfaces = {
  version: 1,
  module: "hello",
  pages: [{ id: "hello", title: "Hello", slash: ["hello"] }],
  terminals: [],
} as const;

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

describe("two packages naming one client module", () => {
  it("adds it once, and hands it over when the first one goes", async () => {
    const extension = (id: string): InstalledExtension => ({
      id,
      name: id,
      version: "1.0.0",
      description: "",
      permissions: { mode: "inherit-profile" },
      program: undefined,
      files: [],
      commands: [],
      tools: [],
      surfaces: { statusSegments: [], actions: [] },
      clientSurfaces: surfaces,
      enabled: true,
    });
    let manager: ClientExtensions | undefined;
    const m = await mountFeature(
      {
        id: "two-packages",
        install(context) {
          manager = createClientExtensions({
            context,
            control: {} as RuntimeControl,
            home: "/tmp/sypi-test-home",
            loaders: { hello: { load: async () => ({ activate: () => () => undefined }) } },
          });
          return () => manager?.dispose();
        },
      },
      ["transcript", "composer"],
    );
    unmounts.push(() => m.view.unmount());
    const second = pageActionId("usage-insights", "hello");
    const first = pageActionId("stats", "hello");
    manager?.sync([extension("usage-insights")]);
    manager?.sync([extension("usage-insights"), extension("stats")]);
    expect(m.actions.get(first)).toBeDefined();
    expect(m.actions.get(second)).toBeUndefined();
    manager?.sync([extension("usage-insights")]);
    expect(m.actions.get(first)).toBeUndefined();
    expect(m.actions.get(second)).toBeDefined();
  });
});
