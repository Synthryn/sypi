# Extension examples

SyPi extensions add tools, commands, event handlers, providers, and terminal UI
to a session. The runnable source lives beside this page in
[`site/docs/extend/extension-examples/`](https://github.com/Synthryn/sypi/tree/dev/site/docs/extend/extension-examples).
This is the user-facing catalog; the only separate fixture is the test-only
dependency-resolution package under `packages/coding-agent/test/fixtures/`.

## Start with a small example

- [Hello tool](https://github.com/Synthryn/sypi/blob/dev/site/docs/extend/extension-examples/hello.ts) registers one tool.
- [Permission gate](https://github.com/Synthryn/sypi/blob/dev/site/docs/extend/extension-examples/permission-gate.ts) asks before a destructive command.
- [Question](https://github.com/Synthryn/sypi/blob/dev/site/docs/extend/extension-examples/question.ts) opens a structured selection UI.
- [Dynamic tools](https://github.com/Synthryn/sypi/blob/dev/site/docs/extend/extension-examples/dynamic-tools.ts) adds tools after startup.

Run an extension from a source checkout with:

```bash
sypi --extension site/docs/extend/extension-examples/hello.ts
```

For a package you intend to keep or publish, use [Create an extension](create-an-extension.md)
and the [official scaffold](https://github.com/Synthryn/sypi/tree/dev/site/docs/extend/extension-examples/ext-template)
instead of copying a one-file example. The scaffold keeps its MIT license and
third-party notices when copied.

## Browse by capability

- [Safety and permissions](https://github.com/Synthryn/sypi/tree/dev/site/docs/extend/extension-examples): `project-trust.ts`, `protected-paths.ts`, `confirm-destructive.ts`, and `dirty-repo-guard.ts`
- [Tools and commands](https://github.com/Synthryn/sypi/tree/dev/site/docs/extend/extension-examples): `todo.ts`, `questionnaire.ts`, `commands.ts`, `tool-override.ts`, and `structured-output.ts`
- [Terminal UI](https://github.com/Synthryn/sypi/tree/dev/site/docs/extend/extension-examples): `custom-header.ts`, `custom-footer.ts`, `modal-editor.ts`, `overlay-test.ts`, and `working-indicator.ts`
- [Session and lifecycle hooks](https://github.com/Synthryn/sypi/tree/dev/site/docs/extend/extension-examples): `bookmark.ts`, `session-name.ts`, `input-transform.ts`, and `reload-runtime.ts`
- [Providers and integrations](https://github.com/Synthryn/sypi/tree/dev/site/docs/extend/extension-examples): the custom provider packages, `ssh.ts`, and `file-trigger.ts`
- [Subagents and resources](https://github.com/Synthryn/sypi/tree/dev/site/docs/extend/extension-examples/subagent): the subagent extension and its prompt resources

Example extensions run with the same permissions as the host process. Read the
source before loading one, especially examples that run shell commands, write
git state, access the network, or load another provider.

## Next

- [Create an extension](create-an-extension.md): scaffold a package
- [Extension permissions](extension-permissions.md): understand the trust boundary
- [Test an extension](test-an-extension.md): use the hermetic extension harness
- [Write an extension](../build/write-an-extension.md): read the full API reference
