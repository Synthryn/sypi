# Code mode

One tool, `run`, takes a small JavaScript program that calls the session's other tools (built-in, MCP and other packages') so the model can sequence, branch, loop and parallelize calls and return only what it needs.

## Install

```sh
sypi --plugin install codemode
```

Or open `/plugins` in a session, choose **Code mode**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Trust model

The package asks for two host capabilities, shown at install review:

- `tool.catalog`: read the model-facing name, description and input schema of the run's tools (never its own). Also usable from its request hook, which adds the rules and a token-budgeted catalog to each request while the tool is selected.
- `tool.nested`: call another tool of the same run from inside a `run` call in progress.

Every nested call is prepared, approved, hooked (plan mode, request hooks) and recorded by the same code a direct model call goes through, with the run's own consent-wrapped tool set: a denied call is a catchable error and nothing ran. Nested calls end with the parent (Esc/Stop cancels them), cannot start after it, are capped (128 per call, 8 at once), cannot target this package's own tools, and appear in the transcript as `<callId>::<n>`.

## Language

Parsed with acorn (a build-time dependency, bundled), then run by an owned interpreter on its own thread with a memory ceiling and a hard time limit. No eval, imports, timers, `this`, classes, prototypes or globals; data crosses as plain JSON. Failures return as diagnostics (`parse`, `unsupported-syntax`, `unknown-tool`, `invalid-input`, `invalid-output`, `limit`, `execution-failure`).

Settings: time limit, most tool calls, largest result, calls at once, catalog size.

Tests run from the repository root with `pnpm test --files plugins/codemode/test/<file>.test.ts`; see CONTRIBUTING.md.
