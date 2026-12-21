import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createSync } from "tar";
import {
  portableContributionMode,
  type ContributionDescriptor,
} from "../../../../packages/protocol/src/plugin-contribution-contract.ts";
import type { PluginManifest } from "../../../../packages/protocol/src/schemas/plugin-manifest.ts";

/** A real installable package archive for runtime tests: the live test peer publishing a command, a bottom component and a tool. */
export const ROOT = new URL("../../../../", import.meta.url);
const contributions: ContributionDescriptor[] = [
  {
    kind: "command",
    contributionId: "ping",
    name: "ping",
    description: "Ping the clock",
    placement: { surface: "command-palette", position: 0 },
    handler: { id: "ping", inputContract: "json-v1", outputContract: "json-v1" },
  },
  {
    kind: "component",
    contributionId: "tick",
    placement: { slot: "bottom", position: 0 },
    requiredInteractions: ["text"],
    fallback: { kind: "text", text: "tick" },
    root: { kind: "text", nodeId: "tick", text: "12:34 tick" },
  },
];
const tool: Extract<ContributionDescriptor, { kind: "tool" }> = {
  kind: "tool",
  contributionId: "clock-now",
  description: "Read the clock",
  handler: { id: "clock-now", inputContract: "now-in", outputContract: "now-out" },
  inputSchemaRevision: "now-in",
  outputSchemaRevision: "now-out",
  inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false },
  outputSchema: {
    type: "object",
    properties: { now: { type: "string" } },
    required: ["now"],
    additionalProperties: false,
  },
  consent: { family: "plugin", capability: "tool.invoke" },
};

/** A real package archive: a manifest, the live test peer that publishes `contributions`, and nothing else. */
export function buildPackage(
  root: string,
  version: string,
  manifestOverrides: Partial<PluginManifest> = {},
): { archive: string; manifest: PluginManifest } {
  const source = join(root, `src-${version}`);
  mkdirSync(source);
  const base = JSON.parse(
    readFileSync(new URL("plugins/notifications/sypi-plugin.json", ROOT), "utf8"),
  ) as PluginManifest;
  const published = [...contributions, tool];
  const manifest: PluginManifest = {
    ...base,
    identity: { ...base.identity, origin: "fixture", id: "clock", version },
    entry: {
      kind: "process",
      command: "node",
      args: [
        "peer.mjs",
        "route",
        "null",
        JSON.stringify(published),
        JSON.stringify(portableContributionMode),
      ],
    },
    commands: [{ id: "ping", name: "ping", description: "Ping the clock" }],
    tools: [tool],
    hooks: [],
    ui: { portable: true, surfaces: ["bottom", "command-palette"] },
    ...manifestOverrides,
  };
  writeFileSync(join(source, "plugin-manifest.json"), JSON.stringify(manifest));
  writeFileSync(
    join(source, "peer.mjs"),
    readFileSync(new URL("tests/fixtures/protocol-peer/live-peer.mjs", ROOT)),
  );
  const archive = join(root, `clock-${version}.tgz`);
  createSync({ cwd: source, gzip: true, file: archive }, ["plugin-manifest.json", "peer.mjs"]);
  return { archive, manifest };
}
export const packageArchive = (root: string, version: string): string =>
  buildPackage(root, version).archive;
