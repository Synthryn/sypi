import { realpathSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readPluginManifestImpact } from "../../../../packages/runtime/src/plugins/manifest.ts";

it("accepts explicit migration sources and rejects ambiguous migration declarations", async () => {
  const root = await mkdtemp(join(realpathSync(tmpdir()), "sypi-migration-manifest-"));
  const manifest = JSON.parse(
    await readFile(
      new URL("../../../../plugins/notifications/sypi-plugin.json", import.meta.url),
      "utf8",
    ),
  );
  const migration = { kind: "process", command: "node", args: ["migrate.mjs"] };
  try {
    for (const [declaration, valid] of [
      [{ migrateFrom: [0, 1], migration }, true],
      [{ migrateFrom: [1] }, false],
      [{ migration }, false],
      [{ migrateFrom: [], migration }, false],
      [{ migrateFrom: [1, 1], migration }, false],
      [{ migrateFrom: [-1], migration }, false],
      [{ migrateFrom: [1.5], migration }, false],
      [{ migrateFrom: [2], migration }, false],
      [{ migrateFrom: ["1"], migration }, false],
      [{ migrateFrom: [1], migration: { kind: "declarative" } }, false],
    ] as const) {
      const state = { schema: 2, concurrentGenerationWrites: true, ...declaration };
      await writeFile(join(root, "plugin.json"), JSON.stringify({ ...manifest, state }));
      const result = await readPluginManifestImpact({
        rootDirectory: root,
        manifestPaths: ["plugin.json"],
        requested: [manifest.identity],
      });
      expect(result.status, JSON.stringify(declaration)).toBe(valid ? "disclosed" : "rejected");
      expect(result.status === "disclosed" ? result.manifests[0]?.state : undefined).toEqual(
        valid ? state : undefined,
      );
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
