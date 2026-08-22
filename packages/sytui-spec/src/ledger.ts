export interface RevisionLedgerEntry {
  readonly contractId: "sytui.core";
  readonly revision: "0.1" | "0.2" | "0.3";
  readonly manifestDigest: string;
}

export interface RevisionLedger {
  readonly ledgerRevision: "0.3";
  readonly hashAlgorithm: "sha256";
  readonly entries: readonly RevisionLedgerEntry[];
}

export const TRUSTED_REVISION_LEDGER: RevisionLedger = Object.freeze({
  ledgerRevision: "0.3",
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
      manifestDigest: "8be71296f668f84910e77a48bebee6f3f6dd9c5829da71f0b993c08c0476eb88",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.3",
      manifestDigest: "54b3a5d705fa58c3fcaef44e1cfefa41b4f0c28506f6fd3041b3232d7c42bf91",
    }),
  ]),
});
