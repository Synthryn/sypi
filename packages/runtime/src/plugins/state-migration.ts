import type { PluginManifest } from "../../../protocol/src/schemas/plugin-manifest.ts";
import type { PluginHostJson } from "../../../protocol/src/plugin-host-contract.ts";
import { readPrivateJson, writePrivateJsonAtomic } from "../storage/private-files.ts";
import type { PluginGenerationRegistry } from "./generations.ts";

/** Runtime-owned private store path, never a plugin-supplied filesystem path. */
export interface StateMigrationInput {
  readonly registry: PluginGenerationRegistry;
  readonly generation: string;
  readonly previous: PluginManifest["state"];
  readonly next: PluginManifest["state"];
  readonly path: string;
  readonly maxBytes: number;
  /** Synchronous transformation: publication happens only after successful serialization. */
  readonly transform: (state: PluginHostJson | undefined) => PluginHostJson;
}

/** Manifest-declared concurrent writers share the store; incompatible writers are fenced through publication.
 * A failed transform leaves the original store and selected generation unchanged and reopens writers.
 * Successful incompatible migration keeps old writers fenced; activation/retirement is explicit.
 */
export async function migratePluginState(input: StateMigrationInput): Promise<void> {
  const migrate = () => {
    const old = readPrivateJson(input.path, input.maxBytes) as PluginHostJson | undefined;
    const next = input.transform(old);
    writePrivateJsonAtomic(input.path, next, input.maxBytes);
  };
  if (input.previous.concurrentGenerationWrites && input.next.concurrentGenerationWrites) {
    migrate();
  } else {
    await input.registry.quiesceWriters(input.generation, async () => migrate());
  }
}
