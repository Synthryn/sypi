import type { InteractionResult } from "@sytui/core";
import {
  artifactError,
  createArtifactPreparation,
  freezeArtifactSnapshot,
  isCompleteArtifactSnapshot,
  rootScopeIdFor,
  validateArtifactSnapshot,
  type InputInteractionArtifactLimits,
  type InputInteractionArtifactPreparation,
  type InputInteractionArtifactSnapshot,
  type InputInteractionArtifacts,
} from "./interaction-artifacts.ts";
import {
  InputInteractionPublicationLeaseManager,
  type InputInteractionPublicationLease,
} from "./interaction-lease.ts";
import {
  applyArtifactRegistries,
  failClosed,
  type InputInteractionRegistries,
} from "./interaction-publication.ts";
import { failure, success } from "./interaction-dispatch-support.ts";

export class InputInteractionPublicationState {
  readonly #registries: InputInteractionRegistries;
  readonly #limits: InputInteractionArtifactLimits;
  #snapshot: InputInteractionArtifactSnapshot | null = null;
  #generation = 0;
  readonly #leases = new InputInteractionPublicationLeaseManager();
  readonly #preparations = new WeakSet<InputInteractionArtifactPreparation>();

  constructor(registries: InputInteractionRegistries, limits: InputInteractionArtifactLimits) {
    this.#registries = registries;
    this.#limits = limits;
  }

  get artifacts(): InputInteractionArtifactSnapshot | null {
    return this.#snapshot;
  }

  acquirePublicationLease(): InteractionResult<InputInteractionPublicationLease> {
    return this.#leases.acquire();
  }

  releasePublicationLease(lease: InputInteractionPublicationLease): InteractionResult<boolean> {
    return this.#leases.release(lease);
  }

  prepareArtifacts(
    artifacts: InputInteractionArtifactSnapshot,
    lease?: InputInteractionPublicationLease,
  ): InteractionResult<InputInteractionArtifactPreparation> {
    const leaseCheck = this.#leases.check(lease?.token, "prepare");
    if (!leaseCheck.ok) return leaseCheck;
    let frozen: InputInteractionArtifactSnapshot;
    try {
      frozen = freezeArtifactSnapshot(artifacts);
    } catch (cause: unknown) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.validate",
          ["a complete interaction artifact snapshot"],
          [cause instanceof Error ? "invalid artifact value" : "unknown artifact value"],
          "derive a complete artifact snapshot from one committed scene",
        ),
      );
    }
    const validated = validateArtifactSnapshot(frozen, this.#limits);
    if (!validated.ok) return validated;
    const preparation = createArtifactPreparation(frozen, this.#generation, lease?.token);
    this.#preparations.add(preparation);
    return success(preparation);
  }

  commitArtifacts(preparation: InputInteractionArtifactPreparation): InteractionResult<boolean> {
    const leaseCheck = this.#leases.check(preparation.leaseToken, "commit");
    if (!leaseCheck.ok) return leaseCheck;
    if (!this.#preparations.has(preparation) || preparation.generation !== this.#generation) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.commit",
          ["a current validated artifact preparation"],
          ["stale or unknown preparation"],
          "prepare the complete artifact snapshot again before committing",
        ),
      );
    }
    const previous = this.#snapshot;
    const applied = applyArtifactRegistries(this.#registries, preparation.artifacts);
    if (!applied.ok) {
      const restored =
        previous === null
          ? failClosed(this.#registries, rootScopeIdFor(preparation.artifacts.focusScopes))
          : applyArtifactRegistries(this.#registries, previous);
      if (!restored.ok) {
        this.#snapshot = null;
        this.#generation += 1;
        return failure(
          artifactError(
            "interaction-target-invalid",
            "interaction.artifacts.rollback",
            ["a restorable interaction publication"],
            ["registry rollback failed"],
            "recreate the interaction host after a failed publication",
          ),
        );
      }
      return applied;
    }
    this.#snapshot = preparation.artifacts;
    this.#generation += 1;
    return success(true);
  }

  replaceArtifacts(
    artifacts: InputInteractionArtifacts | InputInteractionArtifactSnapshot,
  ): InteractionResult<boolean> {
    if (this.#leases.active) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.replace",
          ["no active renderer publication lease"],
          ["renderer publication is in progress"],
          "wait for the active renderer publication to finish before replacing artifacts",
        ),
      );
    }
    if (isCompleteArtifactSnapshot(artifacts)) {
      const preparation = this.prepareArtifacts(artifacts);
      if (!preparation.ok) return preparation;
      return this.commitArtifacts(preparation.value);
    }
    const replaced = this.#registries.hitTester.replace(artifacts.hitRegions);
    if (!replaced.ok) return replaced;
    if (this.#snapshot !== null) {
      this.#snapshot = freezeArtifactSnapshot({
        ...this.#snapshot,
        hitRegions: artifacts.hitRegions,
      });
    }
    this.#generation += 1;
    return replaced;
  }
}
