# Algorithm provenance

> Preparation-only record; not a P5 acceptance claim.

## Boundary

The solver is authored in this directory and uses only Node standard-library file, crypto, and byte APIs. It consumes public JSON contract shapes and does not import SyPi, `@sytui/spec`, `@sytui/core`, `@sytui/host-node`, `@sytui/testing`, or any adapter package.

## Independent algorithms

- scene admission walks IDs and references directly and applies its own revision/refusal checks
- layout uses a local BigInt rational type and cumulative half-even quantizer
- CellFrame checks occupancy and ownership from the declared cells and spans
- transaction checks decode bytes and validates writer boundary/recovery invariants
- recovery replays ordered public scenario events with an explicit local state machine

## Current preparation identities

- vector corpus: `12fcd21388eb2c42ca8ef189bd2bbf69093d940e43930af2d42830ab23936101`
- recovery corpus: `18382dee8f620e30fc163b8730f68e933cb999de5f94687c22257720b4767581`
- digest scope: fixture identity only; output records remain inspectable JSON

## Required next proof

Cross-run agreement must be performed against the accepted immutable corpus, with import/provenance audit and human decision-owner review. This preparation record deliberately does not manufacture that proof.
