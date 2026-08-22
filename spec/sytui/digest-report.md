# SyTUI 0.2 digest report

Contract: `sytui.core:0.2`

Hash algorithm: SHA-256 over UTF-8 bytes. All recorded digests are lowercase
64-character hexadecimal values.

## Revision decision

Revision `0.1` was recorded before concrete closed schemas existed. Its exact
manifest remains at `manifest-0.1.json` as historical evidence, but it is not a
supported input. Binding the first concrete schemas changes contract identity,
so the current contract is a new `0.2` minor revision rather than an editorial
relock.

The transition is auditable as:

- from: `sytui.core:0.1` manifest digest
  `504ed6de350899c39dde810f39db692282908657e16ed00867cb5a8beafc1055`;
- to: `sytui.core:0.2` manifest digest
  `8be71296f668f84910e77a48bebee6f3f6dd9c5829da71f0b993c08c0476eb88`;
- reason: concrete schema documents replace the initial schema identity
  summaries while preserving the accepted semantic invariants.

## Reproduction rules

- `manifestDigest` hashes the manifest's canonical JSON projection after the
  `manifestDigest` field is removed. It therefore binds the schema, revision
  vectors, and every fixture digest below.
- Each schema digest hashes the RFC 8785 canonical JSON bytes of the complete
  checked-in schema document.
- Semantic digests retain the accepted RFC 8785 identity-record hashes because
  the listed behavioral invariants did not change.
- `vectorSetDigest` hashes the exact UTF-8 bytes of `revision-vectors.json`,
  including its final newline.
- `artifactDigests.canonicalValues` hashes the canonical RFC 8785 projection
  of `canonical-values.json`; embedded manifest digest fields are replaced by
  zero digests to avoid a self-reference.
- `artifactDigests.compatibilityMatrix` and
  `artifactDigests.invalidFixtures` hash the exact UTF-8 bytes of their files,
  including the final newline.
- `closed-schema-report.json` records each schema digest, its exact entrypoints,
  the current manifest digest, and the revision decision.
- `revision-ledger.json` retains the historical `0.1` mapping for audit and the
  current `0.2` mapping. Verification refuses `0.1` before consulting it and
  checks the current manifest self-digest before consulting the current entry.

## Recorded digests

Manifest digest:
`8be71296f668f84910e77a48bebee6f3f6dd9c5829da71f0b993c08c0476eb88`

Vector-set digest:
`d9c3de7130a16523d4c7b21a60a9a9f42875c91628840fd18cddf7b17038ced3`

Fixture digests:

- canonical values: `ae9f251fb0e0e42921b653f21b0c724158a9175977163d657db0b607070116da`;
- compatibility matrix: `3b05866d8af1ff924f2def8e8a6ff4baba30b876114035257804b282d1e2b6f1`;
- invalid fixtures: `e19ba8bcd3cdd5064756d66da874f364294775e1a84282bde981d4bb91350897`.

Schema-catalog digest:
`5fd4e65671173fabbfcfc377f74ff3be7c9c2920dd8867f0f63b24d925c5ec8e`

| Contract              | Revision | Semantic SHA-256                                                   | Schema SHA-256                                                     |
| --------------------- | -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `sytui.core`          | `0.2`    | `181dd5aee83d75b6c36b63d25e9ac338220f7262b02f6d31e8b591826e2fed26` | `ee033b0944971b8249cc42cbe38cca3159aaedb16c4ca1a06245420d55ee10a8` |
| `events`              | `0.2`    | `5845a59f79fde2cb4f5eedc89d91461d93ae47b07c330eed8d36cd012dd517eb` | `53fc870ddf0da570954d6d546116b5d6fd9da908a6129f54334c4c762cc73a48` |
| `CellFrame`           | `0.2`    | `5521f70614c0d4da6eef2b01abcca03c32a4090adbeefa6726b106c9615755e0` | `0df6ec6a446c50625b497caa248bb77b7bb23a8ec745b2006ece3de50ff47ee2` |
| `TerminalTransaction` | `0.2`    | `cb3dd8ac28ceed09af2335db3aaf829b674b0e82d62e17554c5d3bcb41d0a2d3` | `ad5b403e1c384052cd336c26c74c24ed7db9141596d5e6592228995379557aae` |
| `accessibility`       | `0.2`    | `085073e068113acf65ca7167404c3cd18c4c1c1e0e182a81fcf17c43fc7f9695` | `5f8e88d4d1012e327d8af609729b20954c96e4486ece956b0231c897488529ca` |
| `scenarios`           | `0.2`    | `b718ca0cbb5278a92242918ab56e6870ebced64184760a6be317bce11a69f876` | `70cd294e4a09fedc2cd350b33794adab1e2d2c42d86d35c1d8d69f293ceda94f` |
| `traces`              | `0.2`    | `7f756393c3997294db9eec5e63392bf29ed89306e84bc529fbe2c93c144f5226` | `b139a5f77aafa92933d9957a42623e5b797ee5e43b9b8d1d2b5a93c03643679a` |

## Compatibility result

The current manifest negotiates exact `0.2` contract identity. The historical
`0.1` manifest is refused as unsupported. Package SemVer, adapters, features,
profiles, and observed route-generation capabilities remain separate axes.
