# SyTUI 0.1 digest report

Contract: `sytui.core:0.1`

Hash algorithm: SHA-256 over UTF-8 bytes. All recorded digests are lowercase
64-character hexadecimal values.

## Reproduction rules

- `manifestDigest` hashes the manifest's canonical JSON projection after the
  `manifestDigest` field is removed. Object keys sort lexicographically; arrays
  retain their declared order. The manifest contains no numeric values.
- Each schema digest hashes the RFC 8785 canonical JSON bytes of its complete
  record in `schema-identities.json`.
- Each semantic digest hashes the RFC 8785 canonical JSON bytes of its complete
  record in `semantic-identities.json`.
- `revision-vectors.json` declares the expected digest for every identity
  record. Tests load the declared artifact paths, canonicalize each record, and
  compare the result with both the vector and manifest revision record.
- `vectorSetDigest` hashes the exact UTF-8 bytes of `revision-vectors.json`,
  including its final newline.
- `revision-ledger.json` mirrors the package's frozen trusted mapping from exact
  contract revision to accepted manifest digest. Manifest verification checks
  this baseline after checking the manifest's self-digest.
- Moving this directory does not alter any digest preimage.

## Immutable schema trail

The `0.1` identity records are accepted immutable artifacts. Closed structural
schemas may be added as separately committed artifacts, but work that changes
an identity record or accepted manifest content must publish and trust a new
exact `major.minor` ledger entry. It may not rewrite the accepted `0.1` hash.

## Recorded digests

Manifest digest:
`504ed6de350899c39dde810f39db692282908657e16ed00867cb5a8beafc1055`

Vector-set digest:
`b1ca86defa8769fa6af0358aa6b5d0ad9b604f4981eed488fa7d0140c3d6aa31`

| Contract              | Revision | Semantic SHA-256                                                   | Schema SHA-256                                                     |
| --------------------- | -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `sytui.core`          | `0.1`    | `181dd5aee83d75b6c36b63d25e9ac338220f7262b02f6d31e8b591826e2fed26` | `e977cc51908a02e40336c1d8cf07a3c7c9fdbb890724935b704b938952962b36` |
| `events`              | `0.1`    | `5845a59f79fde2cb4f5eedc89d91461d93ae47b07c330eed8d36cd012dd517eb` | `c8c5114ac42d9ec939c69a348704fb4dc2fe37d598c25b4f9f327914cc0223f9` |
| `CellFrame`           | `0.1`    | `5521f70614c0d4da6eef2b01abcca03c32a4090adbeefa6726b106c9615755e0` | `757be056269bf226471a1d512f7c28b12a350c87458403d4db55ea92c06b789e` |
| `TerminalTransaction` | `0.1`    | `cb3dd8ac28ceed09af2335db3aaf829b674b0e82d62e17554c5d3bcb41d0a2d3` | `278e99bc9a50d18f622cf6f765f1f693cf756345620480a7d891c286a43048da` |
| `accessibility`       | `0.1`    | `085073e068113acf65ca7167404c3cd18c4c1c1e0e182a81fcf17c43fc7f9695` | `ab94487734706d5a05b99bb6fba4ff5bebbee5a00499213b044dfd5c7b216745` |
| `scenarios`           | `0.1`    | `b718ca0cbb5278a92242918ab56e6870ebced64184760a6be317bce11a69f876` | `5f68507780d53f749a994bbec734cbd50da1052db49f6c4d1b65549425b42964` |
| `traces`              | `0.1`    | `7f756393c3997294db9eec5e63392bf29ed89306e84bc529fbe2c93c144f5226` | `db28f667608d473a62756c68eb958aa70ffaee23297483d0088720e0f647bbe1` |

## Compatibility result

The manifest accepts only exact v0.x contract, adapter, and feature revisions.
Package SemVer, profiles, and route-generation-bound capabilities remain
independent axes. Required unavailable features refuse; optional unavailable
features degrade explicitly. Stale capability observations become typed unknown
evidence with a stable reason. Keyboard and pointer routes normalize to equal
command semantics in the accepted identity records.

Every declared revision-vector and compatibility-matrix case is executed from
its JSON fixture and checked by declared ID and outcome. Every refusal includes
a stable code, redacted expected and received summaries, and an actionable
remedy.

Benchmark results remain evidence records and do not appear in the semantic
revision catalog.
