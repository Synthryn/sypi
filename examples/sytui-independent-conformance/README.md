# Independent conformance oracle and shell demo

This directory also contains a small public-package-only SyTUI shell example.
It is intentionally independent from SyPi application code and demonstrates a
browser-familiar information architecture without hiding terminal constraints:
navbar, explorer sidebar, tabs, main panels, a filter input, jobs table, and a
modal run-details flow. Keyboard and pointer events use the same controller
dispatch API, while the renderer switches between stacked 20-column output and
split 40/80-column output.

Run the deterministic demo from this directory with:

```sh
npm run sytui:demo
```

The demo is a composition example, not a replacement terminal host. An app can
feed its `lines` to a host session and map hit regions to the same
`dispatch(target, input)` calls.

## Oracle

This directory is a standalone, deterministic reference/oracle harness for the
P5-02 preparation lane. It intentionally does **not** claim P5 acceptance,
release readiness, or agreement with the SyTUI TypeScript implementation.

The solver reads small public-contract-shaped fixtures and implements its own
checks for:

- semantic scene snapshots and refusal/generation behavior;
- exact-rational one-dimensional layout vectors with cumulative half-even cell
  quantization;
- complete `CellFrame` occupancy, span, owner, and cursor invariants;
- `TerminalTransaction` byte-boundary and writer/recovery invariants; and
- deterministic scenario recovery traces, including resize, faults, close,
  and keyboard/pointer command parity.

There are no SyPi or `@sytui/*` imports. The implementation uses only Node's
standard library and public JSON fixture shapes. SHA-256 is used once for the
fixture-corpus identity; individual output hashes are deliberately not made a
second source of authority during preparation.

## Commands

From this directory:

```sh
npm run sytui:check
```

The command builds the oracle, regenerates the four preparation artifacts, and
runs the hermetic Node test suite. `sytui:run` regenerates artifacts without
running tests.

## Artifact meanings

| File                                     | Meaning                                                                          |
| ---------------------------------------- | -------------------------------------------------------------------------------- |
| `artifacts/independent-oracle-report.md` | human-readable preparation report and explicit limitations                       |
| `artifacts/vector-agreement.json`        | per-vector solver outcomes for semantic, layout, frame, and transaction fixtures |
| `artifacts/recovery-agreement.json`      | per-scenario recovery outcomes and parity observations                           |
| `artifacts/algorithm-provenance.md`      | implementation boundary and no-import audit                                      |

The artifacts are preparation records, not trusted release evidence. A later
P5-02 run must bind them to the accepted public corpus, verify the second
consumer prerequisite, and obtain the human decision-owner review described in
the SyTUI plan.
