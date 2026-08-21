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
