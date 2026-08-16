export interface RevisionLedgerEntry {
  readonly contractId: "sytui.core";
  readonly revision: "0.1";
  readonly manifestDigest: string;
}

export interface RevisionLedger {
  readonly ledgerRevision: "0.1";
  readonly hashAlgorithm: "sha256";
  readonly entries: readonly RevisionLedgerEntry[];
}

export const TRUSTED_REVISION_LEDGER: RevisionLedger = Object.freeze({
  ledgerRevision: "0.1",
  hashAlgorithm: "sha256",
  entries: Object.freeze([
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.1",
      manifestDigest: "504ed6de350899c39dde810f39db692282908657e16ed00867cb5a8beafc1055",
    }),
  ]),
});
