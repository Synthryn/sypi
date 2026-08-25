/**
 * P8's executable surface, limited to product binaries that are not supplied
 * by the platform. System utilities such as git remain outside this inventory.
 * Unrelated to the THIRD-PARTY-NOTICES license file at the repo root: that
 * file credits inherited source code (see test/attribution.test.ts), while
 * this inventory tracks how third-party executables reach the machine.
 */
export type BinaryDelivery = "embedded" | "fallback" | "path-remedy" | "owner-decision";

export interface ThirdPartyBinaryContract {
  readonly binary: string;
  readonly owner: string;
  readonly delivery: BinaryDelivery;
  readonly ownerDecision?: string;
}

/**
 * This is deliberately an inventory rather than a discovery heuristic: every
 * item has source-level conformance coverage in the companion test.
 */
export const THIRD_PARTY_BINARY_CONTRACTS: readonly ThirdPartyBinaryContract[] = [
  { binary: "fd", owner: "core find", delivery: "embedded" },
  { binary: "rg", owner: "core grep", delivery: "embedded" },
  {
    binary: "ast-grep",
    owner: "edit ast kind",
    delivery: "owner-decision",
    ownerDecision:
      "choose core embedding or a checksummed optional target-asset installer before enabling",
  },
  { binary: "gh", owner: "skills install", delivery: "fallback" },
  { binary: "gh", owner: "tracker extension", delivery: "path-remedy" },
];
