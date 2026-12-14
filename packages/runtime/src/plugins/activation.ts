import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PluginManifestIdentity } from "../../../protocol/src/schemas/plugin-manifest.ts";
import { validatePluginManifestGraph, type PluginManifestQualificationInput } from "./manifest.ts";
import type {
  ActivationResources,
  InstallReceiptStore,
  GraphRevision,
  ReviewedArtifact,
} from "./install-receipts.ts";
import type { PluginGenerationRegistry, GenerationBinding } from "./generations.ts";
import { withStateMigrationPublication, MigratedPluginDataError } from "./state-migration.ts";
import type { PluginEventPublisher } from "./hooks.ts";

export interface LocalActivationInput {
  readonly packages: readonly ({
    readonly review: ReviewedArtifact;
    readonly approvalReceipt: string;
  } & ({ readonly artifactPath: string } | { readonly directory: string }))[];
  readonly requested: readonly PluginManifestIdentity[];
  readonly qualification: PluginManifestQualificationInput;
  /** Resolve only when the complete selected graph is usable; reject to keep the old graph. */
  readonly ready: (graph: GraphRevision, resources: ActivationResources) => Promise<void>;
  readonly migrate?: (graph: GraphRevision, resources: ActivationResources) => Promise<void>;
  /** Persisted data may be newer than the selected graph after publication refusal. */
  readonly stateSchema?: (identity: PluginManifestIdentity, selectedSchema: number) => number;
  readonly prepare?: (() => Promise<void>) | undefined;
  readonly refused?: (graph: GraphRevision) => void | Promise<void>;
  readonly committed?: (graph: GraphRevision) => void;
  /** R3 supplies negotiated handlers and original admitted config, never latest-registry lookups. */
  readonly generations?: {
    readonly registry: PluginGenerationRegistry;
    readonly bindings: (graph: GraphRevision) => readonly GenerationBinding[];
    readonly stateIdentity?: (identity: PluginManifestIdentity) => string;
    readonly replacesWriters?: (graph: GraphRevision, identity: PluginManifestIdentity) => boolean;
  };
  readonly events?: PluginEventPublisher;
  /** A hold the caller already took in turn; this call releases it on every path. */
  readonly held?: () => void;
}
/** Selection changes apply only to new admissions; admitted graph snapshots are never mutated. */
export async function activateLocalGraph(
  store: InstallReceiptStore,
  input: LocalActivationInput,
): Promise<{ transactionId: string; graph: GraphRevision }> {
  let releaseAdmission = input.held;
  // Snapshot before any await: caller edits cannot change the reviewed operation in flight.
  let packages: typeof input.packages;
  try {
    packages = structuredClone(input.packages);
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
    store.requireApprovals(packages);
  } catch (error) {
    // A hold kept past a refused graph would wedge activation for every window.
    releaseAdmission?.();
    throw error;
  }
  releaseAdmission ??= input.generations?.registry.holdActivation();
  let releaseResources: (() => Promise<void>) | undefined;
  let didPublish = false;
  let didMigrate = false;
  try {
    const resources = store.beginActivation(packages.map((item) => item.review));
    releaseResources = async () => {
      try {
        await resources.release(didPublish);
      } catch (error) {
        throw didMigrate ? new MigratedPluginDataError(error) : error;
      }
    };
    // Keep archive parsing out of core startup; activation is an explicit managed operation.
    const { stageLocalArtifact } = await import("./installer.ts");
    const current = store.currentGraphRevisionForAdmission();
    const base = current.revision;
    for (const { review } of packages) {
      const previous = current.packages.find(
        (item) =>
          item.review.manifest.identity.origin === review.manifest.identity.origin &&
          item.review.manifest.identity.id === review.manifest.identity.id,
      )?.review;
      const previousSchema = previous
        ? (input.stateSchema?.(review.manifest.identity, previous.manifest.state.schema) ??
          previous.manifest.state.schema)
        : review.manifest.state.schema;
      if (
        previous &&
        previous.sha256 !== review.sha256 &&
        previous.manifest.state &&
        review.manifest.state &&
        previousSchema !== review.manifest.state.schema &&
        (!review.manifest.state.migrateFrom?.includes(previousSchema) ||
          !review.manifest.state.migration ||
          !input.migrate)
      ) {
        const error = new Error(
          `plugin state schema change ${previousSchema} -> ${review.manifest.state?.schema}: no supported migration declaration`,
        );
        throw previousSchema !== previous.manifest.state.schema
          ? new MigratedPluginDataError(error)
          : error;
      }
    }
    const graph: GraphRevision = {
      revision: randomUUID(),
      packages: packages.map((item) => ({
        review: item.review,
        directory:
          "artifactPath" in item
            ? stageLocalArtifact({
                artifactPath: item.artifactPath,
                review: item.review,
                stagingDirectory: store.stagingDirectory,
              })
            : (() => {
                if (
                  !current.packages.some(
                    (installed) =>
                      installed.directory === item.directory &&
                      isDeepStrictEqual(installed.review, item.review),
                  )
                )
                  throw new Error("staged package is not in the current graph");
                return item.directory;
              })(),
      })),
    };
    const transactionId = store.prepare(base, graph);
    const generations = input.generations;
    const activated: GenerationBinding[] = [];
    let cleanupFailure: unknown;
    let cleanupFailed = false;
    let result: { transactionId: string; graph: GraphRevision };
    const writerFences: ((published?: boolean) => void)[] = [];
    try {
      if (input.prepare) await input.prepare();
      result = await withStateMigrationPublication(async (publish) => {
        for (const { review } of packages) {
          const previous = current.packages.find(
            (item) =>
              item.review.manifest.identity.origin === review.manifest.identity.origin &&
              item.review.manifest.identity.id === review.manifest.identity.id,
          )?.review;
          if (
            (generations?.replacesWriters?.(graph, review.manifest.identity) === false &&
              previous?.manifest.state.schema === review.manifest.state.schema) ||
            !previous ||
            (previous.sha256 === review.sha256 && review.manifest.entry.kind !== "process") ||
            !previous.manifest.state ||
            !review.manifest.state ||
            (previous.manifest.state.schema === review.manifest.state.schema &&
              previous.manifest.state.concurrentGenerationWrites &&
              review.manifest.state.concurrentGenerationWrites)
          )
            continue;
          if (!generations?.stateIdentity)
            throw new Error("plugin state writers cannot be quiesced by this host");
          writerFences.push(
            await generations.registry.quiesceWriters(
              current.revision,
              generations.stateIdentity(review.manifest.identity),
            ),
          );
        }
        if (
          packages.some(({ review }) =>
            current.packages.some(
              ({ review: previous }) =>
                previous.manifest.identity.origin === review.manifest.identity.origin &&
                previous.manifest.identity.id === review.manifest.identity.id &&
                previous.sha256 !== review.sha256 &&
                (input.stateSchema?.(review.manifest.identity, previous.manifest.state.schema) ??
                  previous.manifest.state.schema) !== review.manifest.state.schema,
            ),
          )
        ) {
          if (!input.migrate) throw new Error("plugin state migration unavailable");
          await input.migrate(structuredClone(graph), resources);
          didMigrate = true;
        }
        // Readiness may stage state, but neither it nor graph selection becomes visible on refusal.
        await input.ready(structuredClone(graph), resources);
        store.requireApprovals(packages);
        const commit = () => {
          let published: GraphRevision | undefined;
          try {
            return store.commit(transactionId, (selected) => {
              published = selected;
              didPublish = true;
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
          const committed = generations.registry.commit(graph, bindings, () => publish(commit));
          activated.push(...committed.bindings);
          selected = committed.graph;
        }
        input.committed?.(structuredClone(selected));
        // A published graph must keep its migrated state and live selection even if cleanup failed.
        // Surface cleanup failure only after releasing the publication scope and publishing events.
        return { transactionId, graph: selected };
      });
    } catch (error) {
      if (error instanceof MigratedPluginDataError) didMigrate = true;
      try {
        if (!didPublish) {
          store.abandon(transactionId);
          await input.refused?.(structuredClone(graph));
        }
      } catch (refusalError) {
        if (!didMigrate) throw refusalError;
        const failure = new AggregateError(
          [error, refusalError],
          `${String(error)}; refusal cleanup: ${String(refusalError)}`,
          { cause: refusalError },
        );
        throw failure;
      }
      throw error;
    } finally {
      for (const release of writerFences) release(didPublish || didMigrate);
      for (const { instance, config } of activated)
        if (instance.generation === graph.revision)
          input.events?.lifecycle(instance, "activated", config);
    }
    if (cleanupFailed) throw cleanupFailure;
    return result;
  } catch (error) {
    throw didMigrate && !(error instanceof MigratedPluginDataError)
      ? new MigratedPluginDataError(error)
      : error;
  } finally {
    try {
      await releaseResources?.();
    } finally {
      releaseAdmission?.();
    }
  }
}
