# SyTUI 0.7 digest report

Contract: `sytui.core:0.7`

Hash algorithm: SHA-256 over UTF-8 bytes. All recorded digests are lowercase
64-character hexadecimal values.

## Revision decision

The immutable `sytui.core:0.6` manifest remains archived and its ledger mapping
is unchanged. Admitting an explicitly empty keyboard route list for pointer-only
action bindings changes the checked scene schema, so the current contract is a
new `0.7` minor revision. Omitted keyboard routes remain rejected by the closed
scene schema; projection layers continue to supply their documented defaults.

The transition is auditable as:

- from: `sytui.core:0.6` manifest digest
  `279b09fcb891039cc4c74096941242fe97f88673d81a8b4c3557982b4021bb89`;
- to: `sytui.core:0.7` manifest digest
  `32159b17ba8efb0337794f9305eb4f83b0c4fa4393b3aa87eb8dc0eab987c7b0`;
- reason: pointer-only action bindings extend the immutable 0.6 scene schema
  while preserving explicit projection defaults and required pointer routes.

## Reproduction rules

- `manifestDigest` hashes the manifest's canonical JSON projection after the
  `manifestDigest` field is removed. It therefore binds the schema, revision
  vectors, and every fixture digest below.
- Each schema digest hashes the RFC 8785 canonical JSON bytes of the complete
  checked-in schema document.
- Semantic digests retain the accepted RFC 8785 identity-record hashes because
  the listed behavioral invariants are versioned explicitly.
- `vectorSetDigest` hashes the exact UTF-8 bytes of `revision-vectors.json`,
  including its final newline.
- `artifactDigests.canonicalValues` hashes the canonical RFC 8785 projection
  of `canonical-values.json`; embedded manifest digest fields are replaced by
  zero digests to avoid a self-reference.
- `artifactDigests.compatibilityMatrix` and `artifactDigests.invalidFixtures`
  hash the exact UTF-8 bytes of their files, including the final newline.
- `closed-schema-report.json` records each schema digest, its exact entrypoints,
  the current manifest digest, and the revision decision.
- `revision-ledger.json` retains the historical `0.1` through immutable `0.6`
  mappings and adds the current `0.7` mapping. Verification refuses earlier
  revisions before consulting the current entry.

## Recorded digests

Manifest digest:
`32159b17ba8efb0337794f9305eb4f83b0c4fa4393b3aa87eb8dc0eab987c7b0`

Vector-set digest:
`cf987c4b0e80f0b9d438439a6bc7fe3bfb38198b8e5d3c6b9929c5e6def9685c`

Fixture digests:

- canonical values: `a2327b23b55e369e63459b38ec8dc2530f47d43dd23f7eb1206888696fafb2d5`;
- compatibility matrix: `77c3eb576ef6d1308d7be6fa05a718c89716c7ead298bece2e3acc5be12fa7fd`;
- invalid fixtures: `e9ce0b7a01675ec69532be231d13f7299233dba884795c846803789bef998475`.

Schema-catalog digest:
`7bbaeae372ca537a775980a7ae76e2d8e48071270f671706ce2e89c43d3aa09b`

| Contract              | Revision | Semantic SHA-256                                                   | Schema SHA-256                                                     |
| --------------------- | -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `sytui.core`          | `0.7`    | `3359f62fc4d884f33878c9748ad753db75eaaa596ed100707c44191c283b8ca1` | `7c95c690d08404153461c423fbcbba8e2fba2e0240ecfbc837a36bd83b24b6f1` |
| `events`              | `0.4`    | `dbf109ab8e2f172e1a6506026b7bd69d18e2f3535fdcef00db1ac9445d215eac` | `d6e1e5f2c25f70e783bd25e94e24926429409f227a4c40c1470560c8b1c4abd8` |
| `CellFrame`           | `0.2`    | `5521f70614c0d4da6eef2b01abcca03c32a4090adbeefa6726b106c9615755e0` | `0df6ec6a446c50625b497caa248bb77b7bb23a8ec745b2006ece3de50ff47ee2` |
| `TerminalTransaction` | `0.2`    | `cb3dd8ac28ceed09af2335db3aaf829b674b0e82d62e17554c5d3bcb41d0a2d3` | `ad5b403e1c384052cd336c26c74c24ed7db9141596d5e6592228995379557aae` |
| `accessibility`       | `0.4`    | `b7e0f4be58eff6caded7bb3c5adf82232114ef2656cac64faf8558f32d7b79a4` | `484dd660cbecdaba5fc8f9e0fb4111819e08a28eccca3a6321d0c10d76ad3bc4` |
| `scenarios`           | `0.2`    | `b718ca0cbb5278a92242918ab56e6870ebced64184760a6be317bce11a69f876` | `70cd294e4a09fedc2cd350b33794adab1e2d2c42d86d35c1d8d69f293ceda94f` |
| `traces`              | `0.2`    | `7f756393c3997294db9eec5e63392bf29ed89306e84bc529fbe2c93c144f5226` | `b139a5f77aafa92933d9957a42623e5b797ee5e43b9b8d1d2b5a93c03643679a` |

## Compatibility result

The current manifest negotiates exact `0.7` contract identity. The immutable
`0.6`, `0.5`, `0.4`, `0.3`, `0.2`, and historical `0.1` manifests remain audit
evidence and are refused as unsupported inputs. Package SemVer, adapters, features,
profiles, and observed route-generation capabilities remain separate axes.
