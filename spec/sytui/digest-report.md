# SyTUI 0.8 digest report

Contract: `sytui.core:0.8`

Hash algorithm: SHA-256 over UTF-8 bytes. All recorded digests are lowercase
64-character hexadecimal values.

## Revision decision

The immutable `sytui.core:0.7` manifest remains archived and its ledger mapping
is unchanged. Admitting an explicitly empty pointer route list for keyboard-only
action bindings changes the checked scene schema, so the current contract is a
new `0.8` minor revision. Omitted pointer routes remain rejected by the closed
scene schema; projection layers continue to supply their documented defaults.

The transition is auditable as:

- from: `sytui.core:0.7` manifest digest
  `32159b17ba8efb0337794f9305eb4f83b0c4fa4393b3aa87eb8dc0eab987c7b0`;
- to: `sytui.core:0.8` manifest digest
  `ce03953d55e5a3e270c256e9cba84a335c4c6f4f43ea8bac6b1b233d7af4ce01`;
- reason: explicitly empty pointer routes extend the immutable 0.7 scene schema
  while preserving projection defaults and required route fields.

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
- `revision-ledger.json` retains the historical `0.1` through immutable `0.7`
  mappings and adds the current `0.8` mapping. Verification refuses earlier
  revisions before consulting the current entry.

## Recorded digests

Manifest digest:
`ce03953d55e5a3e270c256e9cba84a335c4c6f4f43ea8bac6b1b233d7af4ce01`

Vector-set digest:
`5270560662177f0a85f04568e5d43572f9a883ddd25d90383b9a8dd7b1cea09a`

Fixture digests:

- canonical values: `53f3638dcb38dd56da33001b749ae970e779098f8c351b3590cd816078b110a1`;
- compatibility matrix: `d74950a73e239e5c2d0ab0becaf1ed83d71e61e7492a02996f15da9225607902`;
- invalid fixtures: `d1a61865453c542574f060f7f4e8b4fc7127865b63ca23fa37551a71218db1f0`.

Schema-catalog digest:
`a8eb3470dee9ab1427180705a9f09518ed0710365de08496811bc847d4424ba9`

| Contract              | Revision | Semantic SHA-256                                                   | Schema SHA-256                                                     |
| --------------------- | -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `sytui.core`          | `0.8`    | `a8039c94ca57352576ed14d3ff9e9d799927792965daed21531f1380b47fd593` | `0cb36db6c8e05aea2282c201bceee383bbaa60e6fd1ceb4119d9e23416d1a3cf` |
| `events`              | `0.4`    | `dbf109ab8e2f172e1a6506026b7bd69d18e2f3535fdcef00db1ac9445d215eac` | `d6e1e5f2c25f70e783bd25e94e24926429409f227a4c40c1470560c8b1c4abd8` |
| `CellFrame`           | `0.2`    | `5521f70614c0d4da6eef2b01abcca03c32a4090adbeefa6726b106c9615755e0` | `0df6ec6a446c50625b497caa248bb77b7bb23a8ec745b2006ece3de50ff47ee2` |
| `TerminalTransaction` | `0.2`    | `cb3dd8ac28ceed09af2335db3aaf829b674b0e82d62e17554c5d3bcb41d0a2d3` | `ad5b403e1c384052cd336c26c74c24ed7db9141596d5e6592228995379557aae` |
| `accessibility`       | `0.4`    | `b7e0f4be58eff6caded7bb3c5adf82232114ef2656cac64faf8558f32d7b79a4` | `484dd660cbecdaba5fc8f9e0fb4111819e08a28eccca3a6321d0c10d76ad3bc4` |
| `scenarios`           | `0.2`    | `b718ca0cbb5278a92242918ab56e6870ebced64184760a6be317bce11a69f876` | `70cd294e4a09fedc2cd350b33794adab1e2d2c42d86d35c1d8d69f293ceda94f` |
| `traces`              | `0.2`    | `7f756393c3997294db9eec5e63392bf29ed89306e84bc529fbe2c93c144f5226` | `b139a5f77aafa92933d9957a42623e5b797ee5e43b9b8d1d2b5a93c03643679a` |

## Compatibility result

The current manifest negotiates exact `0.8` contract identity. The immutable
`0.7`, `0.6`, `0.5`, `0.4`, `0.3`, `0.2`, and historical `0.1` manifests remain audit
evidence and are refused as unsupported inputs. Package SemVer, adapters, features,
profiles, and observed route-generation capabilities remain separate axes.
