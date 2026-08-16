# SDK examples

The SDK lets a Node.js application create and control a SyPi session. Its
runnable source lives beside this page in
[`site/docs/build/sdk-examples/`](https://github.com/Synthryn/sypi/tree/dev/site/docs/build/sdk-examples).

Run an example from a source checkout:

```bash
npx tsx site/docs/build/sdk-examples/01-minimal.ts
```

## Examples

| Example                                                                                                                     | Shows                                              |
| --------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| [01-minimal.ts](https://github.com/Synthryn/sypi/blob/dev/site/docs/build/sdk-examples/01-minimal.ts)                       | Create a session with defaults                     |
| [02-custom-model.ts](https://github.com/Synthryn/sypi/blob/dev/site/docs/build/sdk-examples/02-custom-model.ts)             | Select a model and thinking level                  |
| [03-custom-prompt.ts](https://github.com/Synthryn/sypi/blob/dev/site/docs/build/sdk-examples/03-custom-prompt.ts)           | Replace or extend the system prompt                |
| [04-skills.ts](https://github.com/Synthryn/sypi/blob/dev/site/docs/build/sdk-examples/04-skills.ts)                         | Discover and override skills                       |
| [05-tools.ts](https://github.com/Synthryn/sypi/blob/dev/site/docs/build/sdk-examples/05-tools.ts)                           | Configure built-in tool access                     |
| [06-extensions.ts](https://github.com/Synthryn/sypi/blob/dev/site/docs/build/sdk-examples/06-extensions.ts)                 | Load and observe extensions                        |
| [07-context-files.ts](https://github.com/Synthryn/sypi/blob/dev/site/docs/build/sdk-examples/07-context-files.ts)           | Load `AGENTS.md` context files                     |
| [08-prompt-templates.ts](https://github.com/Synthryn/sypi/blob/dev/site/docs/build/sdk-examples/08-prompt-templates.ts)     | Use file-based prompt templates                    |
| [09-api-keys-and-oauth.ts](https://github.com/Synthryn/sypi/blob/dev/site/docs/build/sdk-examples/09-api-keys-and-oauth.ts) | Resolve API keys and OAuth settings                |
| [10-settings.ts](https://github.com/Synthryn/sypi/blob/dev/site/docs/build/sdk-examples/10-settings.ts)                     | Override session and terminal settings             |
| [11-sessions.ts](https://github.com/Synthryn/sypi/blob/dev/site/docs/build/sdk-examples/11-sessions.ts)                     | Continue, list, and persist sessions               |
| [12-full-control.ts](https://github.com/Synthryn/sypi/blob/dev/site/docs/build/sdk-examples/12-full-control.ts)             | Replace discovery and runtime services             |
| [13-session-runtime.ts](https://github.com/Synthryn/sypi/blob/dev/site/docs/build/sdk-examples/13-session-runtime.ts)       | Recreate cwd-bound services when a session changes |

The examples are typechecked as part of the repository because they exercise
the public SDK surface. For API details, see the [extension API](../extend/extension-api.md)
and the package's generated TypeScript declarations.
