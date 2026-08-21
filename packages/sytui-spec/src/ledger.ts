export interface RevisionLedgerEntry {
  readonly contractId: "sytui.core";
  readonly revision: "0.1" | "0.2";
  readonly manifestDigest: string;
}

export interface RevisionLedger {
  readonly ledgerRevision: "0.2";
  readonly hashAlgorithm: "sha256";
  readonly entries: readonly RevisionLedgerEntry[];
}

export const TRUSTED_REVISION_LEDGER: RevisionLedger = Object.freeze({
  ledgerRevision: "0.2",
  hashAlgorithm: "sha256",
  entries: Object.freeze([
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.1",
      manifestDigest: "504ed6de350899c39dde810f39db692282908657e16ed00867cb5a8beafc1055",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.2",
      manifestDigest: "6492c7d6abcf11ed3b6d61c8276e69dd7be0d35092e6d458a1f4190737268031",
    }),
  ]),
});
