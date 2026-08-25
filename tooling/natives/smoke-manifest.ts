import type { NativeProbe } from "../../packages/coding-agent/src/core/natives.ts";

export interface NativeSmokeManifestEntry {
  readonly id: string;
  /** The real operation a probe must report, never an import claim. */
  readonly exercised: string;
}

/**
 * The functional contract for the Bun smoke runner. Platform execution owns
 * collecting reports; this manifest prevents an import-only probe from being
 * accepted before that evidence is collected.
 */
export const BUN_NATIVE_SMOKE_MANIFEST: readonly NativeSmokeManifestEntry[] = [
  { id: "keyring", exercised: "stored, read back and deleted a throwaway secret" },
  { id: "sqlite", exercised: "created a table, wrote a row and read it back in memory" },
  {
    id: "sqlite-vec",
    exercised: "loaded vec0, indexed two vectors and ranked a nearest-neighbour query",
  },
  {
    id: "onnxruntime",
    exercised: "called the native session loader and required it to reject a bad model in JS",
  },
  { id: "mysql2", exercised: "decoded a server error packet off a live socket" },
  {
    id: "ssh2",
    exercised: "completed a loopback handshake and echoed bytes through a forwarded channel",
  },
  { id: "node-pty", exercised: "allocated a pty and read a child process's output through it" },
];

function invalid(message: string): never {
  throw new Error(`native smoke invalid: ${message}`);
}

/** Require exactly the functional operations declared for every native dependency. */
export function assertBunNativeSmokeManifest(probes: readonly NativeProbe[]): void {
  const actual = new Map(probes.map((probe) => [probe.id, probe]));
  if (actual.size !== probes.length) invalid("a probe id is repeated");
  for (const entry of BUN_NATIVE_SMOKE_MANIFEST) {
    const probe = actual.get(entry.id);
    if (probe === undefined) invalid(`missing probe ${entry.id}`);
    if (probe.exercised !== entry.exercised) {
      invalid(`${entry.id} must exercise ${JSON.stringify(entry.exercised)}`);
    }
    actual.delete(entry.id);
  }
  if (actual.size > 0) invalid(`unmanifested probes: ${[...actual.keys()].join(", ")}`);
}
