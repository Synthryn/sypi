# SyTUI malformed boundary fixtures

Contract: `sytui.core:0.7`

These vectors are rejected before canonical hashing. Diagnostics contain only
stable codes, bounded structural paths, and actionable remedies; fixture
payloads are not copied into errors. Direct runtime-only cases are constructed
by the package test and do not have a JSON representation.

| Fixture                                 | Schema                  | Expected code                    | Input form    |
| --------------------------------------- | ----------------------- | -------------------------------- | ------------- |
| `duplicate-json-key`                    | `ResourceProfile`       | `SYTUI_BOUNDARY_DUPLICATE_KEY`   | json-text     |
| `invalid-unicode`                       | `ResourceProfile`       | `SYTUI_BOUNDARY_INVALID_UNICODE` | json-text     |
| `unsafe-numeric-projection`             | `ResourceProfile`       | `SYTUI_BOUNDARY_UNSAFE_NUMBER`   | json-text     |
| `unknown-scene-field`                   | `SceneSnapshot`         | `SYTUI_SCHEMA_VALIDATION_FAILED` | value         |
| `missing-required-scene-field`          | `SceneSnapshot`         | `SYTUI_SCHEMA_VALIDATION_FAILED` | value         |
| `uint64-out-of-range`                   | `SceneSnapshot`         | `SYTUI_ID_OUT_OF_RANGE`          | value         |
| `keyboard-without-pointer-parity`       | `SceneSnapshot`         | `SYTUI_SCHEMA_VALIDATION_FAILED` | value         |
| `keyboard-routes-omitted`               | `SceneSnapshot`         | `SYTUI_SCHEMA_VALIDATION_FAILED` | value         |
| `dangling-scene-child`                  | `SceneSnapshot`         | `SYTUI_CROSS_REFERENCE_INVALID`  | value         |
| `scene-ownership-cycle`                 | `SceneSnapshot`         | `SYTUI_GRAPH_CYCLE`              | value         |
| `orphan-cell-continuation`              | `CellFrame`             | `SYTUI_CROSS_REFERENCE_INVALID`  | value         |
| `cell-head-at-wrong-position`           | `CellFrame`             | `SYTUI_CROSS_REFERENCE_INVALID`  | value         |
| `continuation-outside-owner-width`      | `CellFrame`             | `SYTUI_CROSS_REFERENCE_INVALID`  | value         |
| `duplicate-cell-span-ownership`         | `CellFrame`             | `SYTUI_CROSS_REFERENCE_INVALID`  | value         |
| `span-exceeds-frame-row`                | `CellFrame`             | `SYTUI_CROSS_REFERENCE_INVALID`  | value         |
| `writer-offset-out-of-range`            | `TerminalTransaction`   | `SYTUI_CROSS_REFERENCE_INVALID`  | value         |
| `transaction-output-budget-exceeded`    | `TerminalTransaction`   | `SYTUI_BOUNDARY_LIMIT_EXCEEDED`  | value         |
| `transaction-operation-budget-exceeded` | `TerminalTransaction`   | `SYTUI_BOUNDARY_LIMIT_EXCEEDED`  | value         |
| `transaction-boundary-budget-exceeded`  | `TerminalTransaction`   | `SYTUI_BOUNDARY_LIMIT_EXCEEDED`  | value         |
| `transaction-message-budget-exceeded`   | `TerminalTransaction`   | `SYTUI_BOUNDARY_LIMIT_EXCEEDED`  | value         |
| `unordered-semantic-trace`              | `SemanticSnapshot`      | `SYTUI_CROSS_REFERENCE_INVALID`  | value         |
| `dangling-accessibility-focus`          | `AccessibilitySnapshot` | `SYTUI_CROSS_REFERENCE_INVALID`  | value         |
| `stale-scenario-capabilities`           | `Scenario`              | `SYTUI_CROSS_REFERENCE_INVALID`  | value         |
| `invalid-benchmark-percentiles`         | `BenchmarkResult`       | `SYTUI_CROSS_REFERENCE_INVALID`  | value         |
| `duplicate-capability-request`          | `ExtensionManifest`     | `SYTUI_CROSS_REFERENCE_INVALID`  | value         |
| `untrusted-critical-manifest-feature`   | `ContractManifest`      | `SYTUI_HASH_MISMATCH`            | value         |
| `terminal-control-in-unknown-field`     | `SceneSnapshot`         | `SYTUI_SCHEMA_VALIDATION_FAILED` | value         |
| `direct-object-cycle`                   | `SceneSnapshot`         | `SYTUI_BOUNDARY_CYCLE`           | runtime-cycle |

The rejection tests preserve the prior accepted canonical value and hash. The
scene fixtures also prove unique ownership, cycle/reference rejection, and
explicit keyboard or pointer-only routing for every declared action binding.
