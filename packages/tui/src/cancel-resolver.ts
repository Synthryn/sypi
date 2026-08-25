/** Cancellation priority shared by keyboard and pointer input. */
export type CancelRung =
  | "request"
  | "focused-layer"
  | "live-operation"
  | "shell-mode"
  | "navigation";

export type CancelGesture =
  | { readonly kind: "keyboard"; readonly data: string }
  | {
      readonly kind: "pointer";
      readonly data: string;
      readonly column: number;
      readonly row: number;
    };

export interface CancelClaim {
  readonly rung: CancelRung;
  isActive(): boolean;
  settle(gesture: CancelGesture): void;
}

export type CancelResolution =
  | { readonly status: "settled"; readonly rung: CancelRung }
  | { readonly status: "unhandled" };

const CANCEL_ORDER: readonly CancelRung[] = [
  "request",
  "focused-layer",
  "live-operation",
  "shell-mode",
  "navigation",
];

/** Settles one active cancellation claim, choosing the newest claim on a rung. */
export class CancelResolver {
  private readonly claims = new Map<CancelRung, CancelClaim[]>();

  register(claim: CancelClaim): () => void {
    const claims = this.claims.get(claim.rung) ?? [];
    claims.push(claim);
    this.claims.set(claim.rung, claims);
    let registered = true;
    return () => {
      if (!registered) return;
      registered = false;
      const index = claims.lastIndexOf(claim);
      if (index !== -1) claims.splice(index, 1);
      if (claims.length === 0) this.claims.delete(claim.rung);
    };
  }

  resolve(gesture: CancelGesture, contextClaims: readonly CancelClaim[] = []): CancelResolution {
    for (const rung of CANCEL_ORDER) {
      for (let index = contextClaims.length - 1; index >= 0; index -= 1) {
        const claim = contextClaims[index];
        if (claim?.rung !== rung || !claim.isActive()) continue;
        claim.settle(gesture);
        return { status: "settled", rung };
      }
      const claims = this.claims.get(rung);
      if (claims === undefined) continue;
      for (let index = claims.length - 1; index >= 0; index -= 1) {
        const claim = claims[index];
        if (claim === undefined || !claim.isActive()) continue;
        claim.settle(gesture);
        return { status: "settled", rung };
      }
    }
    return { status: "unhandled" };
  }

  clear(): void {
    this.claims.clear();
  }
}
