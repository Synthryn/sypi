import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "vitest";
import { parseCachedManifest } from "../../../../packages/runtime/src/plugins/manifest-cache.ts";

const source = readFileSync(
  new URL("../../../../plugins/kubernetes/sypi-plugin.json", import.meta.url),
  "utf8",
);
const base = JSON.parse(source) as Record<string, unknown>;
const parse = (text: string) => parseCachedManifest(Buffer.from(text));

test.each([
  ["manifestVersion", 2],
  ["identity", { id: "x" }],
  ["hostProtocol", "~1"],
  ["platforms", []],
  ["entry", { command: "node" }],
  ["runtimes", 1],
  ["commands", 1],
  ["dependencies", 1],
  ["tools", 1],
  ["loops", 1],
  ["childRoles", 1],
  ["providers", 1],
  ["hooks", 1],
  ["ui", 1],
  ["state", 1],
  ["requestedCapabilities", ["a", "a"]],
  ["impact", 1],
  ["permissionMode", "all"],
  ["hostValues", ["root"]],
  ["guidedSetup", "none"],
  ["provides", 1],
  ["secretSettings", 1],
  ["channels", 1],
  ["settings", 1],
  ["maxResponseBytes", 1.5],
  ["displayName", ""],
  ["toolTitles", 1],
  ["menus", 1],
  ["clientSurfaces", 1],
  ["machineUse", { programs: "git" }],
  ["engines", { sypi: "~1" }],
  ["surprise", true],
])("a bad %s is named in the error", (field, value) => {
  assert.throws(() => parse(JSON.stringify({ ...base, [field]: value })), new RegExp(field, "u"));
});

test("a missing required field and an unknown machine use key are named", () => {
  const { hooks: _hooks, ...rest } = base;
  assert.throws(() => parse(JSON.stringify(rest)), /"hooks"/u);
  assert.throws(
    () => parse(JSON.stringify({ ...base, machineUse: { camera: ["on"] } })),
    /machineUse\.camera/u,
  );
});

test("an indented manifest is read; duplicate keys and unsafe numbers are still refused", () => {
  assert.equal(parse(JSON.stringify(base, undefined, 2)).identity.id, "kubernetes");
  const indented = JSON.stringify(base, undefined, 2);
  assert.throws(
    () => parse(indented.replace('"hooks"', '"tools": [],\n  "hooks"')),
    /duplicate keys/u,
  );
  assert.throws(
    () => parse(indented.replace('"schema": ', '"schema": 9007199254740993')),
    /invalid-metadata/u,
  );
});
