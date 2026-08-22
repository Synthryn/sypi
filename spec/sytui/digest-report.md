# SyTUI 0.4 digest report

Contract: `sytui.core:0.4`

Hash algorithm: SHA-256 over UTF-8 bytes. All recorded digests are lowercase
64-character hexadecimal values.

## Revision decision

The immutable `sytui.core:0.3` manifest remains at `manifest-0.3.json` and its
ledger mapping is unchanged. Adding the checkbox semantic role changes the
closed scene, events, and accessibility schemas, so the current contract is a
new `0.4` minor revision. The events and accessibility documents advance from
`0.2` to `0.3` within the new manifest.

The transition is auditable as:

- from: `sytui.core:0.3` manifest digest
  `54b3a5d705fa58c3fcaef44e1cfefa41b4f0c28506f6fd3041b3232d7c42bf91`;
- to: `sytui.core:0.4` manifest digest
  `87741508fa9f2e3ed4c759bafc1366e3afe6e5235ba8f262ef3c1f33c38f8781`;
- reason: the checkbox semantic role extends the immutable 0.3 accessibility
  projection while preserving existing semantic identity invariants.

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
- `revision-ledger.json` retains the historical `0.1`, immutable `0.2`, and
  immutable `0.3` mappings and adds the current `0.4` mapping. Verification
  refuses earlier revisions before consulting the current entry.

## Recorded digests

Manifest digest:
`87741508fa9f2e3ed4c759bafc1366e3afe6e5235ba8f262ef3c1f33c38f8781`

Vector-set digest:
`6e2ca601e086aa7ec475eee2acdb842b6949a5aedae849a7e3889843d2e4dd86`

Fixture digests:

- canonical values: `23248a75be6609aead84f520bced59f83195f5b92629bb085bdfe0a8ea8b20c4`;
- compatibility matrix: `5f42c9424a6fef8339e83d3a0dffeeda48d440f8cee9ee5375a41ed67611bb08`;
- invalid fixtures: `ea8f61d7aa4e4a87288d92a7f7d60fabe32c2baf67bcdcd4be6c41fd6dae9aee`.

Schema-catalog digest:
`524ca64a8c6cb1e48582cae908be209c87c71d8ae2b29abe4799ee4240d632ab`

| Contract              | Revision | Semantic SHA-256                                                   | Schema SHA-256                                                     |
| --------------------- | -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `sytui.core`          | `0.4`    | `181dd5aee83d75b6c36b63d25e9ac338220f7262b02f6d31e8b591826e2fed26` | `ee922f528a3e9e985d22b28f3477310c6480c5d6b9d2805d8da875ed00dc0550` |
| `events`              | `0.3`    | `5845a59f79fde2cb4f5eedc89d91461d93ae47b07c330eed8d36cd012dd517eb` | `3bc9dcdfd63037ccfeb51ce6bfe83de428e2e6a6f224504307e990367320dcaf` |
| `CellFrame`           | `0.2`    | `5521f70614c0d4da6eef2b01abcca03c32a4090adbeefa6726b106c9615755e0` | `0df6ec6a446c50625b497caa248bb77b7bb23a8ec745b2006ece3de50ff47ee2` |
| `TerminalTransaction` | `0.2`    | `cb3dd8ac28ceed09af2335db3aaf829b674b0e82d62e17554c5d3bcb41d0a2d3` | `ad5b403e1c384052cd336c26c74c24ed7db9141596d5e6592228995379557aae` |
| `accessibility`       | `0.3`    | `085073e068113acf65ca7167404c3cd18c4c1c1e0e182a81fcf17c43fc7f9695` | `7e6f9c052cb7ce5a2c2fd681e092c29bf3c7faf8c6e7ad370c7681a982ad7a26` |
| `scenarios`           | `0.2`    | `b718ca0cbb5278a92242918ab56e6870ebced64184760a6be317bce11a69f876` | `70cd294e4a09fedc2cd350b33794adab1e2d2c42d86d35c1d8d69f293ceda94f` |
| `traces`              | `0.2`    | `7f756393c3997294db9eec5e63392bf29ed89306e84bc529fbe2c93c144f5226` | `b139a5f77aafa92933d9957a42623e5b797ee5e43b9b8d1d2b5a93c03643679a` |

## Compatibility result

The current manifest negotiates exact `0.4` contract identity. The immutable
`0.3`, `0.2`, and historical `0.1` manifests remain audit evidence and are
refused as unsupported inputs. Package SemVer, adapters, features, profiles,
and observed route-generation capabilities remain separate axes.
