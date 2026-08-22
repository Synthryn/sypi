# SyTUI 0.3 digest report

Contract: `sytui.core:0.3`

Hash algorithm: SHA-256 over UTF-8 bytes. All recorded digests are lowercase
64-character hexadecimal values.

## Revision decision

The immutable `sytui.core:0.2` manifest remains at `manifest-0.2.json` and its
ledger mapping is unchanged. Adding named semantic glyph identity changes the
closed scene schema, so the current contract is a new `0.3` minor revision.

The transition is auditable as:

- from: `sytui.core:0.2` manifest digest
  `8be71296f668f84910e77a48bebee6f3f6dd9c5829da71f0b993c08c0476eb88`;
- to: `sytui.core:0.3` manifest digest
  `54b3a5d705fa58c3fcaef44e1cfefa41b4f0c28506f6fd3041b3232d7c42bf91`;
- reason: named semantic glyph identity extends the closed scene schema while
  preserving authored text and existing behavioral invariants.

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
- `revision-ledger.json` retains the historical `0.1` and immutable `0.2`
  mappings and adds the current `0.3` mapping. Verification refuses earlier
  revisions before consulting the current entry.

## Recorded digests

Manifest digest:
`54b3a5d705fa58c3fcaef44e1cfefa41b4f0c28506f6fd3041b3232d7c42bf91`

Vector-set digest:
`64761689d3d2ef0ebfc577aac05ed4bbb9676508acf65da61ee4db82a295e35b`

Fixture digests:

- canonical values: `a4e4a5b7b341d95f5db799cadf3a995814ad47165345a1985b3d5a68fcaacf00`;
- compatibility matrix: `8fe976846fe57130cd60f871b2cab6b763d23efa5d279b7b463d44965bcfffaa`;
- invalid fixtures: `9242b0d00470801c84ba6e4ca2340dcbf608924704d870e4cee70561bfd592fa`.

Schema-catalog digest:
`474a189f43605ccfa4a15a1bd5f29b9c29652d1b6e34ce67fa0b85c74541848a`

| Contract              | Revision | Semantic SHA-256                                                   | Schema SHA-256                                                     |
| --------------------- | -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `sytui.core`          | `0.3`    | `181dd5aee83d75b6c36b63d25e9ac338220f7262b02f6d31e8b591826e2fed26` | `d120bad53ae4d44f176af67ffb649744fbad478594027e926ae19fc9a0383a56` |
| `events`              | `0.2`    | `5845a59f79fde2cb4f5eedc89d91461d93ae47b07c330eed8d36cd012dd517eb` | `53fc870ddf0da570954d6d546116b5d6fd9da908a6129f54334c4c762cc73a48` |
| `CellFrame`           | `0.2`    | `5521f70614c0d4da6eef2b01abcca03c32a4090adbeefa6726b106c9615755e0` | `0df6ec6a446c50625b497caa248bb77b7bb23a8ec745b2006ece3de50ff47ee2` |
| `TerminalTransaction` | `0.2`    | `cb3dd8ac28ceed09af2335db3aaf829b674b0e82d62e17554c5d3bcb41d0a2d3` | `ad5b403e1c384052cd336c26c74c24ed7db9141596d5e6592228995379557aae` |
| `accessibility`       | `0.2`    | `085073e068113acf65ca7167404c3cd18c4c1c1e0e182a81fcf17c43fc7f9695` | `5f8e88d4d1012e327d8af609729b20954c96e4486ece956b0231c897488529ca` |
| `scenarios`           | `0.2`    | `b718ca0cbb5278a92242918ab56e6870ebced64184760a6be317bce11a69f876` | `70cd294e4a09fedc2cd350b33794adab1e2d2c42d86d35c1d8d69f293ceda94f` |
| `traces`              | `0.2`    | `7f756393c3997294db9eec5e63392bf29ed89306e84bc529fbe2c93c144f5226` | `b139a5f77aafa92933d9957a42623e5b797ee5e43b9b8d1d2b5a93c03643679a` |

## Compatibility result

The current manifest negotiates exact `0.3` contract identity. The immutable
`0.2` and historical `0.1` manifests remain audit evidence and are refused as
unsupported inputs. Package SemVer, adapters, features, profiles, and observed
route-generation capabilities remain separate axes.
