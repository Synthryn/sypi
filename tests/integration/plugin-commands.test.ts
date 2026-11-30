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

type Declared = { name: string; icon?: string; aliases?: string[] };
const declared = (id: string): Declared[] =>
  (
    JSON.parse(readFileSync(resolve("plugins", id, "sypi-plugin.json"), "utf8")) as {
      commands?: Declared[];
    }
  ).commands ?? [];

it("every official command has an icon, and aliases are slash names no other command answers to", () => {
  const core = new Set([
    ...defaultMeta(defaultConfig("/tmp/home").keys).flatMap((action) => action.slash ?? []),
    ...Object.values(COMMAND_ALIASES).flat(),
    ...Object.keys(COMMAND_ALIASES),
  ]);
  const owners = new Map<string, string[]>();
  const commands = catalog.packages.flatMap(({ id }) =>
    declared(id).map((command) => ({ id, command })),
  );
  expect(commands.length).toBeGreaterThan(0);
  for (const { id, command } of commands) {
    expect(command.icon, `${id}/${command.name}`).toMatch(/^[a-z][A-Za-z0-9.-]*$/u);
    for (const name of [command.name, ...(command.aliases ?? [])]) {
      expect(name).toMatch(/^[a-z][a-z0-9-]{0,63}$/u);
      owners.set(name, [...(owners.get(name) ?? []), `${id}/${command.name}`]);
    }
  }
  expect([...owners].filter(([, ids]) => ids.length > 1)).toEqual([]);
  const aliases = catalog.packages.flatMap(({ id }) =>
    declared(id).flatMap((c) => c.aliases ?? []),
  );
  expect(aliases.filter((alias) => core.has(alias))).toEqual([]);
});

it("the familiar plugin aliases are in place", () => {
  expect(declared("memory").find((c) => c.name === "memory-list")?.aliases).toContain("memory");
  expect(declared("subagents").find((c) => c.name === "delegate")?.aliases).toContain("subagents");
});
