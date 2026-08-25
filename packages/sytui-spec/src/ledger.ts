export interface RevisionLedgerEntry {
  readonly contractId: "sytui.core";
  readonly revision: "0.1" | "0.2" | "0.3" | "0.4" | "0.5" | "0.6" | "0.7" | "0.8";
  readonly manifestDigest: string;
}

export interface RevisionLedger {
  readonly ledgerRevision: "0.8";
  readonly hashAlgorithm: "sha256";
  readonly entries: readonly RevisionLedgerEntry[];
}

export const TRUSTED_REVISION_LEDGER: RevisionLedger = Object.freeze({
  ledgerRevision: "0.8",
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
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.3",
      manifestDigest: "54b3a5d705fa58c3fcaef44e1cfefa41b4f0c28506f6fd3041b3232d7c42bf91",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.4",
      manifestDigest: "87741508fa9f2e3ed4c759bafc1366e3afe6e5235ba8f262ef3c1f33c38f8781",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.5",
      manifestDigest: "0ca647f42afe31414b122876c37c8d1cc849905957baa7eb980d2d4211c74acb",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.6",
      manifestDigest: "279b09fcb891039cc4c74096941242fe97f88673d81a8b4c3557982b4021bb89",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.7",
      manifestDigest: "32159b17ba8efb0337794f9305eb4f83b0c4fa4393b3aa87eb8dc0eab987c7b0",
    }),
    Object.freeze({
      contractId: "sytui.core",
      revision: "0.8",
      manifestDigest: "ce03953d55e5a3e270c256e9cba84a335c4c6f4f43ea8bac6b1b233d7af4ce01",
    }),
  ]),
});
