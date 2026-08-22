# SyTUI 0.5 digest report

Contract: `sytui.core:0.5`

Hash algorithm: SHA-256 over UTF-8 bytes. All recorded digests are lowercase
64-character hexadecimal values.

## Revision decision

The immutable `sytui.core:0.4` manifest remains archived and its ledger mapping
is unchanged. Extending the semantic vocabulary and accessibility/event
payloads changes the checked schemas, so the current contract is a new `0.5`
minor revision. The events and accessibility documents advance from `0.3` to
`0.4` within the new manifest.

The transition is auditable as:

- from: `sytui.core:0.4` manifest digest
  `87741508fa9f2e3ed4c759bafc1366e3afe6e5235ba8f262ef3c1f33c38f8781`;
- to: `sytui.core:0.5` manifest digest
  `0ca647f42afe31414b122876c37c8d1cc849905957baa7eb980d2d4211c74acb`;
- reason: the expanded semantic role vocabulary and accessibility/event
  payloads extend the immutable 0.4 projection while preserving its identity
  invariants.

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
- `artifactDigests.compatibilityMatrix` and `artifactDigests.invalidFixtures`
  hash the exact UTF-8 bytes of their files, including the final newline.
- `closed-schema-report.json` records each schema digest, its exact entrypoints,
  the current manifest digest, and the revision decision.
- `revision-ledger.json` retains the historical `0.1` through immutable `0.4`
  mappings and adds the current `0.5` mapping. Verification refuses earlier
  revisions before consulting the current entry.

## Recorded digests

Manifest digest:
`0ca647f42afe31414b122876c37c8d1cc849905957baa7eb980d2d4211c74acb`

Vector-set digest:
`7784d28ad334d0b43f6bca8d6e3cdf44d53d24fabc042877635299a76e4aee7b`

Fixture digests:

- canonical values: `f80dd75d8733cd7863941d9d38551a49167e8be57e86bb1d8a1fbada72549251`;
- compatibility matrix: `87e909dfaa06a4bf85755cd447fd9d221080916813bbe96c11cc4e556ba7a291`;
- invalid fixtures: `64122e5ba2904a95cd1c472593badc3e571488677f5981259cf4b78c672c855d`.

Schema-catalog digest:
`4d7e281d8990b447d84db5dffb8469295058b1b2696546e2dad61df5ec4fe889`

| Contract              | Revision | Semantic SHA-256                                                   | Schema SHA-256                                                     |
| --------------------- | -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `sytui.core`          | `0.5`    | `c3c42d8f6b9a0733a73d225c5ec51627f1c53e5db5a06cb1811dc7264faa3050` | `eeeddbfa075076051055b376e3499a718e12a61b3e39f4fb440d6d3398550291` |
| `events`              | `0.4`    | `dbf109ab8e2f172e1a6506026b7bd69d18e2f3535fdcef00db1ac9445d215eac` | `d6e1e5f2c25f70e783bd25e94e24926429409f227a4c40c1470560c8b1c4abd8` |
| `CellFrame`           | `0.2`    | `5521f70614c0d4da6eef2b01abcca03c32a4090adbeefa6726b106c9615755e0` | `0df6ec6a446c50625b497caa248bb77b7bb23a8ec745b2006ece3de50ff47ee2` |
| `TerminalTransaction` | `0.2`    | `cb3dd8ac28ceed09af2335db3aaf829b674b0e82d62e17554c5d3bcb41d0a2d3` | `ad5b403e1c384052cd336c26c74c24ed7db9141596d5e6592228995379557aae` |
| `accessibility`       | `0.4`    | `b7e0f4be58eff6caded7bb3c5adf82232114ef2656cac64faf8558f32d7b79a4` | `484dd660cbecdaba5fc8f9e0fb4111819e08a28eccca3a6321d0c10d76ad3bc4` |
| `scenarios`           | `0.2`    | `b718ca0cbb5278a92242918ab56e6870ebced64184760a6be317bce11a69f876` | `70cd294e4a09fedc2cd350b33794adab1e2d2c42d86d35c1d8d69f293ceda94f` |
| `traces`              | `0.2`    | `7f756393c3997294db9eec5e63392bf29ed89306e84bc529fbe2c93c144f5226` | `b139a5f77aafa92933d9957a42623e5b797ee5e43b9b8d1d2b5a93c03643679a` |

## Compatibility result

The current manifest negotiates exact `0.5` contract identity. The immutable
`0.4`, `0.3`, `0.2`, and historical `0.1` manifests remain audit evidence and
are refused as unsupported inputs. Package SemVer, adapters, features,
profiles, and observed route-generation capabilities remain separate axes.
