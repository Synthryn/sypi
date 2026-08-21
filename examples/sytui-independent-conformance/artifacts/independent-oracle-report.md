# Independent oracle report

> Preparation-only P5-02 lane. This is not an acceptance or release claim.

## Corpus

- vector fixture identity: `12fcd21388eb2c42ca8ef189bd2bbf69093d940e43930af2d42830ab23936101`
- recovery fixture identity: `18382dee8f620e30fc163b8730f68e933cb999de5f94687c22257720b4767581`
- hashing policy: one SHA-256 identity per fixture corpus; no per-output authority hash

| family              | vectors | agreed | mismatches |
| ------------------- | ------: | -----: | ---------: |
| semantic snapshots  |       4 |      4 |          0 |
| rational layout     |       3 |      3 |          0 |
| CellFrame           |       2 |      2 |          0 |
| TerminalTransaction |       3 |      3 |          0 |
| recovery traces     |       4 |      4 |          0 |

## Checks

- semantic: closed IDs, roots, references, action routes, and monotonic revisions
- layout: BigInt rational allocation and cumulative half-even quantization
- CellFrame: dimensions, row-major occupancy, span ownership, links, styles, cursor, and profile IDs
- transactions: base64, monotonic write boundaries, accepted offset, writer/recovery state
- recovery: ordered virtual events, resize invalidation, desynchronization, close outcomes, and paired command path

## Limitations

- Fixtures are intentionally small and local; they are not the complete conformance corpus.
- The solver does not import or execute SyTUI TypeScript algorithms, so these records are not yet cross-implementation agreement evidence.
- A later run must bind the accepted public corpus and human decision-owner review before P5-02 can be considered complete.
