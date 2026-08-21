import type { InteractionError, InteractionResult } from "@sytui/core";

import { artifactError } from "./interaction-artifacts.ts";

export interface InputInteractionPublicationLease {
  readonly token: symbol;
}

export class InputInteractionPublicationLeaseManager {
  #lease: InputInteractionPublicationLease | null = null;

  get active(): boolean {
    return this.#lease !== null;
  }

  check(token: symbol | undefined, operation: "commit" | "prepare"): InteractionResult<boolean> {
    if (
      (this.#lease === null && token === undefined) ||
      (this.#lease !== null && token === this.#lease.token)
    ) {
      return success(true);
    }
    return failure(
      artifactError(
        "interaction-target-invalid",
        `interaction.artifacts.${operation}`,
        ["the active renderer publication lease"],
        [
          this.#lease === null
            ? "preparation lease is no longer active"
            : "direct artifact publication is blocked while a renderer owns the lease",
        ],
        "use the active renderer publication lease for prepare and commit",
      ),
    );
  }

  acquire(): InteractionResult<InputInteractionPublicationLease> {
    if (this.#lease !== null) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.lease",
          ["an available interaction publication lease"],
          ["another renderer publication is in progress"],
          "wait for the active renderer publication to finish before replacing artifacts",
        ),
      );
    }
    const lease = Object.freeze({ token: Symbol("sytui-interaction-publication") });
    this.#lease = lease;
    return success(lease);
  }

  release(lease: InputInteractionPublicationLease): InteractionResult<boolean> {
    if (this.#lease?.token !== lease.token) {
      return failure(
        artifactError(
          "interaction-target-invalid",
          "interaction.artifacts.lease.release",
          ["the active interaction publication lease"],
          ["unknown or already released lease"],
          "release only the lease acquired by the current renderer publication",
        ),
      );
    }
    this.#lease = null;
    return success(true);
  }
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}
