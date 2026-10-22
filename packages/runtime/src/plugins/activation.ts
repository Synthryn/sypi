import { randomUUID } from "node:crypto";
import type { PluginManifestIdentity } from "../../../protocol/src/schemas/plugin-manifest.ts";
import { validatePluginManifestGraph, type PluginManifestQualificationInput } from "./manifest.ts";
import { stageLocalArtifact } from "./installer.ts";
import type { InstallReceiptStore, GraphRevision, ReviewedArtifact } from "./install-receipts.ts";
import type { PluginGenerationRegistry, GenerationBinding } from "./generations.ts";
import { withStateMigrationPublication } from "./state-migration.ts";

export interface LocalActivationInput {
  readonly packages: readonly {
    readonly artifactPath: string;
    readonly review: ReviewedArtifact;
    readonly approvalReceipt: string;
  }[];
  readonly requested: readonly PluginManifestIdentity[];
  readonly qualification: PluginManifestQualificationInput;
  /** Resolve only when the complete selected graph is usable; reject to keep the old graph. */
  readonly ready: (graph: GraphRevision) => Promise<void>;
  /** R3 supplies negotiated handlers and original admitted config, never latest-registry lookups. */
  readonly generations?: {
    readonly registry: PluginGenerationRegistry;
    readonly bindings: (graph: GraphRevision) => readonly GenerationBinding[];
  };
}
/** Selection changes apply only to new admissions; admitted graph snapshots are never mutated. */
export async function activateLocalGraph(
  store: InstallReceiptStore,
  input: LocalActivationInput,
): Promise<{ transactionId: string; graph: GraphRevision }> {
  // Snapshot before any await: caller edits cannot change the reviewed operation in flight.
  const packages = structuredClone(input.packages);
  const disclosure = validatePluginManifestGraph(
    packages.map((item) => item.review.manifest),
    input.requested,
    input.qualification,
  );
  if (disclosure.status !== "disclosed") throw new Error(`invalid graph: ${disclosure.reason}`);
  if (disclosure.qualification.status !== "matched-supplied-inputs")
    throw new Error("graph compatibility is unqualified");
  if (disclosure.manifests.length !== packages.length)
    throw new Error("unselected packages in graph");
  for (const item of packages) store.requireApproval(item.approvalReceipt, item.review);
  const base = store.currentGraphRevisionForAdmission().revision;
  const graph: GraphRevision = {
    revision: randomUUID(),
    packages: packages.map((item) => ({
      review: item.review,
      directory: stageLocalArtifact({
        artifactPath: item.artifactPath,
        review: item.review,
        stagingDirectory: store.stagingDirectory,
      }),
    })),
  };
  const transactionId = store.prepare(base, graph);
  const generations = input.generations;
  return withStateMigrationPublication(async (publish) => {
    // Readiness may stage state, but neither it nor graph selection becomes visible on refusal.
    await input.ready(structuredClone(graph));
    for (const item of packages) store.requireApproval(item.approvalReceipt, item.review);
    let cleanupFailure: unknown;
    let cleanupFailed = false;
    const commit = () => {
      let published: GraphRevision | undefined;
      try {
        return store.commit(transactionId, (selected) => {
          published = selected;
        });
      } catch (error) {
        if (!published) throw error;
        cleanupFailure = error;
        cleanupFailed = true;
        return published;
      }
    };
    let selected: GraphRevision;
    if (!generations) selected = publish(commit);
    else {
      const bindings = generations.bindings(structuredClone(graph));
      selected = generations.registry.commit(graph, bindings, () => publish(commit)).graph;
    }
    // A published graph must keep its migrated state and live selection even if cleanup failed.
    if (cleanupFailed) throw cleanupFailure;
    return { transactionId, graph: selected };
  });
}
