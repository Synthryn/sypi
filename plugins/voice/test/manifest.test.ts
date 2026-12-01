import { expect, it } from "vitest";
import { parsePluginSettings } from "../../../packages/protocol/src/schemas/plugin-settings.ts";
import { checkManifest } from "../../manifest-contract.ts";
import { DEFAULTS } from "../src/config.ts";
import { declarations } from "../src/declarations.ts";
import manifest from "../sypi-plugin.json" with { type: "json" };

it("is a manifest and declarations the host accepts, with slash names nothing else holds", () => {
  expect(() => checkManifest(manifest as never, declarations)).not.toThrow();
});

it("/dictate is a command of its own and /voice no longer answers to a 'dictate' alias", () => {
  const commands = manifest.commands as { name: string; aliases?: string[] }[];
  expect(commands.map(({ name }) => name)).toEqual(["dictate", "speak", "hush", "voice"]);
  expect(commands.flatMap(({ aliases }) => aliases ?? [])).toEqual([]);
});

it("declares every package setting the host form draws, each default equal to the plugin's own", () => {
  const fields = parsePluginSettings(manifest.settings);
  expect(fields).toBeDefined();
  const unknown = (fields ?? []).filter(({ id }) => !(id in DEFAULTS)).map(({ id }) => id);
  expect(unknown).toEqual([]);
  const differing = (fields ?? []).filter(
    (field) => "default" in field && field.default !== DEFAULTS[field.id as keyof typeof DEFAULTS],
  );
  expect(differing.map(({ id }) => id)).toEqual([]);
  // Every setting the plugin reads is on the form.
  expect((fields ?? []).map(({ id }) => id).toSorted()).toEqual(Object.keys(DEFAULTS).toSorted());
});
