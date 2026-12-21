# Embedding SyPi

`@synthryn/sypi/sdk/embed` lets another Node program start (or attach to) a SyPi runtime, send prompts, stream
typed events, answer approvals and dispose cleanly. It speaks the runtime's existing private
local-service protocol through `packages/client`; there is no second protocol and no access to runtime
internals. It sits beside the other `@synthryn/sypi/sdk/*` entries (see [Plugin SDK](plugin-sdk.md)) and shares
their stability rules: the names below are the supported surface.

Runnable examples: [`examples/embed-prompt.mjs`](examples/embed-prompt.mjs) (start, stream, deny) and
[`examples/embed-attach-abort.mjs`](examples/embed-attach-abort.mjs) (attach, allow, abort).

```js
import { startSession } from "@synthryn/sypi/sdk/embed";

const session = await startSession({ stateDirectory, workspaceDirectory });
const run = await session.prompt("Update notes.txt");
for await (const event of run.events) {
  if (event.type === "text") console.log(event.text);
  if (event.type === "approval.requested") await session.answerApproval(event.approval.id, "deny");
}
console.log((await run.result).status); // "completed" | "failed" | "stopped"
await session.dispose();
```

## API

| Export                                          | Purpose                                                                                                    |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `startSession(options)`                         | Forks the runtime for an owner-only `stateDirectory` and connects. `dispose()` stops that runtime.         |
| `attachSession({ socketPath, credentialPath })` | Connects to a serving runtime (`runtime.sock`, `runtime-user.token`). `dispose()` closes only this client. |
| `SypiSession.prompt(text)`                      | Sends one prompt; resolves once the runtime admitted it. One run at a time (`run-in-progress`).            |
| `SypiPromptRun.events`                          | `AsyncIterable<SypiEvent>`, iterate once; ends after the `terminal` event.                                 |
| `SypiPromptRun.result`                          | Promise of `{ submissionId, status, text? }`; rejects with `SypiSdkError` if the session dies first.       |
| `SypiSession.answerApproval(id, decision)`      | `"allow"` runs the call once, `"deny"` refuses it. The run waits until it is answered.                     |
| `SypiPromptRun.abort()`, `SypiSession.abort()`  | Ask the runtime to stop the run. Idempotent; a no-op after the run ended.                                  |
| `SypiSession.dispose()`                         | Closes connections (and the owned runtime). Idempotent; a pending `result` rejects with `disposed`.        |

`StartSessionOptions`: `stateDirectory` (created `0700` if missing), `workspaceDirectory`,
`runtimeArgs` (passed to the runtime, for example `--allow-files src --allow-file-writes src` or
`--command-approval always-ask`), `runtimeEntry`, `startTimeoutMs`, `stopTimeoutMs`.

### Events

`SypiEvent` is a discriminated union on `type`:

- `text`: the reply so far (the whole text, not a delta);
- `lifecycle`: a typed protocol `LifecycleEvent` of this run (`tool.started`, `tool.finished`,
  `approval.resolved`, ...), exported as a type;
- `approval.requested`: a `SypiApproval`, either `{ kind: "file", id, operation, path }` or
  `{ kind: "command", id, action }`;
- `terminal`: `{ result }`, the last event.

File and command approvals are only requested for what the runtime's grants allow; grant access with
`runtimeArgs`. Approvals are never answered for you: an unanswered approval keeps the run waiting
(the runtime's own `--approval-unattended-ms` still applies), so answer it, abort, or dispose.

### Errors

Every failure is a `SypiSdkError` with a `code`: `runtime-start-failed`, `connection-failed`,
`protocol-error`, `not-admitted`, `run-in-progress`, `unknown-approval`, `disposed`. The original
failure is in `cause`.

## Notes

- A session uses two local connections: one carries the prompt and its notifications, the other
  carries approvals and stop requests, because a prompt occupies its connection until the run ends.
- `startSession` needs the runtime entry built beside the package (the default) or `runtimeEntry`.
  One runtime serves one state directory; point two `startSession` calls at different directories.
- Closing a client is not remote cancellation. Call `abort()` first if the run should stop; disposing
  a session from `startSession` stops the runtime process, which cancels unanswered approvals and
  running work durably, never replaying them.
