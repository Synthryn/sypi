import { expect, it } from "vitest";
import { checkManifest } from "../../manifest-contract.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

it("is a manifest the host accepts, whose client module ships with the client", () => {
  expect(() => checkManifest(manifest as never)).not.toThrow();
});

it("declares only kinds the person has settings for", async () => {
  const { PANE_KINDS } = await import("../../../apps/sypi/src/config/domains/panes.ts");
  for (const terminal of manifest.clientSurfaces.terminals)
    expect(PANE_KINDS as readonly string[]).toContain(terminal.id);
});
