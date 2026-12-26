import { expect, it } from "vitest";
import { checkManifest } from "../../manifest-contract.ts";
import { parsePluginSettings } from "../../../packages/protocol/src/schemas/plugin-settings.ts";
import { settingRefusal } from "../../../packages/protocol/src/setting-protection.ts";
import { declarations } from "../src/declarations.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

it("is a manifest and declarations the host accepts, with slash names nothing else holds", () => {
  expect(() => checkManifest(manifest as never, declarations)).not.toThrow();
});

const consent = (id: string) =>
  (manifest.tools as { contributionId: string; consent?: { everyCall?: true } }[]).find(
    (item) => item.contributionId === id,
  )?.consent;

it("asks for every upload call and keeps the safety settings out of an agent's reach", () => {
  expect(consent("browser.upload")?.everyCall).toBe(true);
  expect(consent("browser.eval")?.everyCall).toBe(true);
  // A click or typed text can send data out, so a saved grant must not cover it.
  expect(consent("browser.click")?.everyCall).toBe(true);
  expect(consent("browser.snapshot")?.everyCall).toBeUndefined();

  const fields = parsePluginSettings(manifest.settings) ?? [];
  expect(fields.length).toBe(manifest.settings.length);
  for (const id of ["attachUrl", "allowedHosts", "allowUploads"]) {
    const field = fields.find((item) => item.id === id);
    expect(settingRefusal(`plugins.browser.${id}`, field?.sensitive !== false), id).toBeDefined();
  }
  // Control: a field that declares itself readable is not refused.
  expect(settingRefusal("plugins.browser.maxTabs", false)).toBeUndefined();
});
