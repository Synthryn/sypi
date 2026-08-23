# SyTUI 0.6 digest report

Contract: `sytui.core:0.6`

Hash algorithm: SHA-256 over UTF-8 bytes. All recorded digests are lowercase
64-character hexadecimal values.

## Revision decision

The immutable `sytui.core:0.5` manifest remains archived and its ledger mapping
is unchanged. Adding a dedicated admitted overlay anchor field changes the
checked scene schema, so the current contract is a new `0.6` minor revision.
Generic semantic relationships remain independent from visual placement.

The transition is auditable as:

- from: `sytui.core:0.5` manifest digest
  `0ca647f42afe31414b122876c37c8d1cc849905957baa7eb980d2d4211c74acb`;
- to: `sytui.core:0.6` manifest digest
  `279b09fcb891039cc4c74096941242fe97f88673d81a8b4c3557982b4021bb89`;
- reason: explicit admitted overlay anchors extend the immutable 0.5 scene
  schema while preserving generic semantic relationship ordering.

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
- `revision-ledger.json` retains the historical `0.1` through immutable `0.5`
  mappings and adds the current `0.6` mapping. Verification refuses earlier
  revisions before consulting the current entry.

## Recorded digests

Manifest digest:
`279b09fcb891039cc4c74096941242fe97f88673d81a8b4c3557982b4021bb89`

Vector-set digest:
`a472ed05afd0b74895a3bb2dfa24126c89d24b6ebac0907782ad55b74fc93d2d`

Fixture digests:

- canonical values: `d5f51de53281d7c9cf19671d07c2d28389c244f85eb3d57837f76124e9d77869`;
- compatibility matrix: `254441488f94b8c9eefda47faf066f498c96829a8ac75e768f757db8f0775e26`;
- invalid fixtures: `622368adeceec4c5e4c333e41c62c71d3e18ec5a5799eaacfb82a67c24b68a17`.

Schema-catalog digest:
`f58bbf2d4306775cca0f9f3d4a30a653bc7bacedb49f17ce70b294c8a852282f`

| Contract              | Revision | Semantic SHA-256                                                   | Schema SHA-256                                                     |
| --------------------- | -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `sytui.core`          | `0.6`    | `1e23f5cc473cdf16e994a1304299ea48b288e83a0feeecda64a7dc08a76a875b` | `1bde82c626c53c2e3aafb3d9d4d192cb76af8f074367d7bd2ec04f265d81ed0c` |
| `events`              | `0.4`    | `dbf109ab8e2f172e1a6506026b7bd69d18e2f3535fdcef00db1ac9445d215eac` | `d6e1e5f2c25f70e783bd25e94e24926429409f227a4c40c1470560c8b1c4abd8` |
| `CellFrame`           | `0.2`    | `5521f70614c0d4da6eef2b01abcca03c32a4090adbeefa6726b106c9615755e0` | `0df6ec6a446c50625b497caa248bb77b7bb23a8ec745b2006ece3de50ff47ee2` |
| `TerminalTransaction` | `0.2`    | `cb3dd8ac28ceed09af2335db3aaf829b674b0e82d62e17554c5d3bcb41d0a2d3` | `ad5b403e1c384052cd336c26c74c24ed7db9141596d5e6592228995379557aae` |
| `accessibility`       | `0.4`    | `b7e0f4be58eff6caded7bb3c5adf82232114ef2656cac64faf8558f32d7b79a4` | `484dd660cbecdaba5fc8f9e0fb4111819e08a28eccca3a6321d0c10d76ad3bc4` |
| `scenarios`           | `0.2`    | `b718ca0cbb5278a92242918ab56e6870ebced64184760a6be317bce11a69f876` | `70cd294e4a09fedc2cd350b33794adab1e2d2c42d86d35c1d8d69f293ceda94f` |
| `traces`              | `0.2`    | `7f756393c3997294db9eec5e63392bf29ed89306e84bc529fbe2c93c144f5226` | `b139a5f77aafa92933d9957a42623e5b797ee5e43b9b8d1d2b5a93c03643679a` |

## Compatibility result

The current manifest negotiates exact `0.6` contract identity. The immutable
`0.5`, `0.4`, `0.3`, `0.2`, and historical `0.1` manifests remain audit
evidence and are refused as unsupported inputs. Package SemVer, adapters, features,
profiles, and observed route-generation capabilities remain separate axes.
