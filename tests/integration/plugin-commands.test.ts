import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { COMMAND_ALIASES } from "../../apps/sypi/src/actions/aliases.ts";
import { defaultMeta } from "../../apps/sypi/src/actions/defaults.ts";
import { defaultConfig } from "../../apps/sypi/src/config/schema.ts";
import { expect, it } from "vitest";

// JSON.parse is `any`; the annotations document the shapes read here.
const catalog: { packages: { id: string }[] } = JSON.parse(
  readFileSync(resolve("catalog", "packages.json"), "utf8"),
);

it("no two official packages declare the same slash command", () => {
  const owners = new Map<string, string[]>();
  for (const { id } of catalog.packages) {
    const manifest: { commands?: { name: string }[] } = JSON.parse(
      readFileSync(resolve("plugins", id, "sypi-plugin.json"), "utf8"),
    );
    for (const { name } of manifest.commands ?? [])
      owners.set(name, [...(owners.get(name) ?? []), id]);
  }
  expect(owners.size).toBeGreaterThan(0);
  const clashes = [...owners].filter(([, ids]) => ids.length > 1);
  expect(clashes).toEqual([]);
});

it("no familiar alias is a name a core or package command declares itself", () => {
  const own = new Set(
    defaultMeta(defaultConfig("/tmp/home").keys).flatMap((action) => action.slash ?? []),
  );
  for (const { id } of catalog.packages) {
    const manifest: { commands?: { name: string }[] } = JSON.parse(
      readFileSync(resolve("plugins", id, "sypi-plugin.json"), "utf8"),
    );
    for (const { name } of manifest.commands ?? []) own.add(name);
  }
  expect(
    Object.values(COMMAND_ALIASES)
      .flat()
      .filter((alias) => own.has(alias)),
  ).toEqual([]);
});
