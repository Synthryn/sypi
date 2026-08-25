# SyPi takeover contract

This is the SyTUI-side contract test and migration inventory for replacing the
SyPi terminal UI. It names the old integration points without importing or
modifying SyPi. The executable companion is
`test/sypi-takeover-contract.test.mjs`; run it after the package build with

```sh
npm --prefix packages/sytui run test -- --test-name-pattern=takeover
```

The test imports only the public `sytui` and `sytui/ui` package entrypoints.
That keeps a green result meaningful for a future packed consumer: it does not
prove that SyPi can switch without an adapter, and it does not authorize a
stable release. Run `npm --prefix packages/sytui run pack:check` separately for
the clean tarball install proof.

The packed check is a production-shaped consumer, not an export-list smoke
test. It installs the local tarballs into a clean offline consumer and drives
auth, settings, external-editor, rollback, media, transcript, approvals,
questions, notifications, and editor state through rendering, input, failure,
teardown, and recovery. Adapter-required rows must expose a callable bridge and
return a redacted failure when the application-owned capability is unavailable;
deferred rows must not invent a facade export. The check also verifies that the
consumer resolves only its installed package graph rather than workspace
sources.

## Inventory

`covered` means that the public facade exposes a typed runtime surface and the
contract test exercises its composition boundary. `adapter-required` means the
application must translate SyPi-owned state or an external resource into that
surface. `deferred` means no public takeover surface exists yet; the test keeps
that gap explicit rather than treating an unrelated component as equivalent.

| Surface              | SyPi integration point to replace                          | SyTUI public surface                                                           | Status           |
| -------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------- |
| startup              | `TUI.start()` and the interactive entrypoint               | `runApp`, `createApp`, `start`                                                 | covered          |
| auth                 | provider/login state owned by the application              | `createSytuiAuthAdapter` plus application-owned auth controls                  | adapter-required |
| model                | SyPi state and subscriptions                               | `createAppSource`, `AppSource`, `setState`, `updateState`                      | covered          |
| session              | `TUI` and `ProcessTerminal` lifetime                       | `SytuiApp.run`, `step`, `close`, `dispose`                                     | covered          |
| transcript           | transcript state and Markdown renderer                     | `Transcript`, `Markdown`, `AgentStream`                                        | covered          |
| tools                | tool-call rows and expandable payloads                     | `StructuredToolParts`                                                          | covered          |
| approvals            | permission blocker and decision actions                    | `ApprovalQueue`, `ApprovalQueueController`                                     | covered          |
| questions            | question blocker and answer actions                        | `QuestionQueue`, `QuestionQueueController`                                     | covered          |
| settings             | `SettingsList` and settings persistence                    | `createSytuiSettingsSource`, `List`, `Form`                                    | adapter-required |
| extensions           | extension registration and isolation                       | `createSytuiExtensionAdapter`, `@sytui/extension-sdk`, `@sytui/extension-host` | adapter-required |
| notifications        | transient status and notification messages                 | `Toast`, `ToastStack`, `StatusState`                                           | covered          |
| images               | Kitty/iTerm2/Sixel image protocol                          | `Image`, `Media`, capability handoff                                           | covered          |
| editor               | `Editor`, `Input`, autocomplete, clipboard                 | `Editor`, `DocumentEditor`, `Input`, `Composer`                                | covered          |
| external-editor      | application-spawned editor process                         | `createSytuiExternalEditorAdapter`; caller-owned handoff                       | adapter-required |
| terminal-owner       | raw mode, alternate screen, input and restoration          | `createApp` caller-owned lifecycle or `runApp` owner                           | covered          |
| failure              | loader/error UI and terminal failure handling              | `SytuiAppError`, `FailureState`, run/close receipts                            | covered          |
| rollback             | caller-specific state rollback after a failed action       | `runSytuiTransaction`; caller-owned rollback callback                          | adapter-required |
| physical-routes      | POSIX PTY, ConPTY, multiplexers, SSH, and proxied stdio    | route evidence and host adapters                                               | deferred         |
| mobile-accessibility | Termux/iPhone-sized layouts and native accessibility hosts | responsive semantics and accessibility projections                             | evidence-gated   |
| trusted-performance  | streaming, resize-storm, and stability-soak budgets        | bounded diagnostics and release evidence tooling                               | deferred         |

## Mobile and accessibility evidence

The public contract has deterministic coverage for compact 20-column frames, no-color output, and semantic focus metadata. The takeover contract test exercises that projection through the packed facade and bounds every rendered span to the compact viewport.

Native accessibility bridges, a Termux session, and an iPhone-sized physical terminal are separate evidence cells. SyTUI must not infer those claims from headless rendering or a host label. The release lab remains fail-closed until a cooperating native host and authenticated physical route worker provide receipts bound to the current commit and contract revision. Run `npm run sytui:release:evidence`; a blocked result is expected until those receipts exist.

## Takeover rule

SyPi may begin an adapter spike only when the covered rows stay green in a
clean packed consumer and each adapter-required row has an owned implementation
and integration test. A green contract test is evidence of the SyTUI boundary,
not evidence that SyPi has already switched. Images, extension loading, and
physical terminal-route evidence remain separate release gates.

The extension and media framework surfaces are now implemented and covered at
their package boundaries. `createSytuiExtensionAdapter` is the public bridge
for extension admission, compatibility, capability negotiation, and supervised
lifecycle. SyPi still owns registration policy, the isolated runner, and
provider-specific media delivery; those application integrations are
intentionally not inferred from public component exports.
