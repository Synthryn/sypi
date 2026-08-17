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
      manifestDigest: "b7e572a8b9dd346bffaaeb916015abfda0b09ee918fe58aabf0d5fafb9a0d4fe",
    }),
  ]),
});
