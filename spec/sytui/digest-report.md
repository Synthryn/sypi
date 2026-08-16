# SyTUI 0.1 digest report

Contract: `sytui.core:0.1`

Hash algorithm: SHA-256 over UTF-8 bytes. All recorded digests are lowercase
64-character hexadecimal values.

## Reproduction rules

- `manifestDigest` hashes the manifest's canonical JSON projection after the
  `manifestDigest` field is removed. Object keys sort lexicographically; arrays
  retain their declared order. The manifest contains no numeric values.
- Each semantic digest hashes
  `sytui.semantic<NUL><contractId>:<revision><NUL><semanticDescriptor>`.
- Each schema digest hashes
  `sytui.schema<NUL><contractId>:<revision><NUL><schemaDescriptor>`.
- `vectorSetDigest` hashes the exact UTF-8 bytes of `revision-vectors.json`,
  including its final newline.
- `manifest.json` and `revision-vectors.json` are the only inputs. Moving this
  directory does not alter any digest preimage.

## Recorded digests

Manifest digest:
`03f3cfbbc185ac7cbcaecc219eff6341c5473a1af582db992636d210b44b991a`

Vector-set digest:
`803247a527e2b9e1f513b324c3b6550fc4fa5f82983dbe08d646c1c61d981520`

| Contract              | Revision | Semantic SHA-256                                                   | Schema SHA-256                                                     |
| --------------------- | -------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `sytui.core`          | `0.1`    | `39764599f504f55e4b82d8d041f2a38140224f86a03214518e86aa060f8fa9ab` | `0f6fa1e14eb105488f5f514b64b83eed43f718ffa8564153f026c57e99eee440` |
| `events`              | `0.1`    | `7fe16f294158de074f1faf7bf86439b14a69edec0128b8ad1f5d199491df4cf0` | `7b442c863691fd74713ab5b7d23f3f144843c1652ca9cf8c6935fdaf70cee452` |
| `CellFrame`           | `0.1`    | `873f17f33e1a6bf4a6f811312b1ad7e877d5a47b4efa490b381b0f477f748187` | `0879f8ccacb15fca4190658ca98365e6d518ab598d18b41ea40ec4234de74d46` |
| `TerminalTransaction` | `0.1`    | `7364a41fcdacc402f62deb0ef80887581e10a85d2e037a1c67d9f8ad5f47df45` | `ca522c2fa1ff3f0399a928084aa19b2e266c99b80487beda200a6fcdd1ece01e` |
| `accessibility`       | `0.1`    | `d1d451c3221e11074b4696a71b51f97bf39fcdfd8969593d24d16cc2aee77695` | `87f6e0f935ce93cb080d65be579f46db1a1b4fdb0f07f7dd7f85fb67e2255b11` |
| `scenarios`           | `0.1`    | `5e5cabf0f90644577f3f757fdbef760b1b0b95ed3afbf15e428e2ec1046f2f9c` | `d03e3180f7bfeb580f0bca6c8f9b42947b49aeb5227f1495e23c2f79654bb0c4` |
| `traces`              | `0.1`    | `8720be9426a312fbd14f9f56feb8a270ebdebcb698b51a118bc2c1d57a2a82e8` | `ae5cf50119082201511da6c4970bcc624e1ff2e441485a450518e00bce739e6a` |

## Compatibility result

The manifest accepts only exact v0.x contract, adapter, and feature revisions.
Package SemVer, profiles, and observed capabilities remain independent axes.
Unknown critical features reject; unknown optional features produce an explicit
unavailable result. Every refusal includes a stable code, expected and received
summaries, and an actionable remedy.

Benchmark results remain evidence records and do not appear in the semantic
revision catalog.
