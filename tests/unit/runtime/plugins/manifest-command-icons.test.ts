import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readPluginManifestImpact } from "../../../../packages/runtime/src/plugins/manifest.ts";

const identity = {
  origin: "local:notes",
  id: "notes",
  version: "1.0.0",
  digest: `sha256:${"c".repeat(64)}`,
};
const base = {
  manifestVersion: 1,
  identity,
  hostProtocol: "^1.0.0",
  platforms: ["darwin-arm64"],
  dependencies: [],
  entry: { kind: "declarative" },
  runtimes: [],
  tools: [],
  hooks: [],
  ui: { portable: true, surfaces: [] },
  state: { schema: 1, concurrentGenerationWrites: false },
  requestedCapabilities: [],
  impact: {
    staticPrompt: [],
    conditionalPrompt: [],
    modelCalls: { beforeInvocation: "none", afterInvocation: "workflow-dependent" },
    contextBytes: { status: "unknown" },
    tokens: { status: "unknown" },
  },
};
const command = (name: string, extra: Record<string, unknown> = {}) => ({
  id: name,
  name,
  description: `Run ${name}`,
  ...extra,
});

async function disclose(commands: unknown[]) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "sypi-cmd-icons-"));
  try {
    await writeFile(join(root, "plugin.json"), JSON.stringify({ ...base, commands }));
    return await readPluginManifestImpact({
      rootDirectory: root,
      manifestPaths: ["plugin.json"],
      requested: [identity],
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

it("carries a command's icon and aliases to the disclosed manifest", async () => {
  const result = await disclose([command("note", { icon: "note", aliases: ["n", "jot"] })]);
  expect(result.status).toBe("disclosed");
  const found = result.status === "disclosed" ? result.manifests[0]?.commands[0] : undefined;
  expect(found).toMatchObject({ icon: "note", aliases: ["n", "jot"] });
});

it("refuses an icon or alias of the wrong shape", async () => {
  for (const extra of [
    { icon: "Not An Icon" },
    { icon: 3 },
    { aliases: ["/slash"] },
    { aliases: ["Upper"] },
    { aliases: "n" },
    { aliases: ["a", "b", "c", "d", "e", "f", "g", "h", "i"] },
  ])
    expect((await disclose([command("note", extra)])).status, JSON.stringify(extra)).not.toBe(
      "disclosed",
    );
});

it("refuses an alias that repeats a name or alias of the same package", async () => {
  expect(
    (await disclose([command("note"), command("pad", { aliases: ["note"] })])).status,
  ).not.toBe("disclosed");
  expect(
    (await disclose([command("note", { aliases: ["n"] }), command("pad", { aliases: ["n"] })]))
      .status,
  ).not.toBe("disclosed");
});
