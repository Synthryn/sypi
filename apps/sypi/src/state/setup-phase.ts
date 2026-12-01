/**
 * Where a guided setup sheet is in its one flow: waiting on the runtime's first answer (a cold
 * runtime takes seconds), idle, applying the form, or showing how the last apply ended. The
 * outcome lives in the phase because a result and a failure never stand together.
 */
export type SetupPhase =
  | { readonly kind: "loading" }
  | { readonly kind: "ready" }
  | { readonly kind: "busy" }
  | { readonly kind: "failed"; readonly reason: string }
  | { readonly kind: "done"; readonly notice: string };

export const READY: SetupPhase = { kind: "ready" };

/** Neither waiting on the runtime nor applying: the form may be submitted. */
export const idle = (phase: SetupPhase): boolean =>
  phase.kind !== "loading" && phase.kind !== "busy";
