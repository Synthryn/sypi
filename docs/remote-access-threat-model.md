# Threat model: reaching SyPi from another device

**Nothing described here is built.** SyPi has no remote access, web client or server mode. This
page says what would have to be true before any of it is written. The [threat model](threat-model.md)
of SyPi as it is today still applies.

Logging in to the computer over SSH and running SyPi there ([phone and tablet](phone.md)) is not
remote access in this sense: SSH decides who gets in, and they get your whole user account.

## What is protected

- Your shell and files. Whoever can drive SyPi can send prompts and answer permission requests, so
  they can run commands as you.
- Provider credentials, plugin secrets and MCP environment values.
- Conversations: they hold source code, command output and whatever tools read.
- Your money: a turn costs what the provider charges.

## Who attacks

- Someone on the same network (office, café, home with untrusted devices).
- Someone on the internet, if the port is reachable through a router, tunnel or relay.
- A web page open in a browser on either device, trying to reach a local port.
- Whoever holds a lost, stolen or shared phone, or a copied pairing link or token.
- The operator of a relay or tunnel, or anyone who breaks into it.
- A prompt injection that gets the model to open or widen the access itself.

## Ways in that a remote door would add

A listening port, the pairing step, the stored secret on the other device, every request that can
send a prompt, answer a permission request, change a setting or read a file, the pages served to a
browser, and any relay in between.

## What today's local-only design gives

- The runtime is reached through a Unix socket in a private state folder (mode 0700). The socket and
  tokens are readable by your user only, and there are separate tokens for the client, the model and
  plugins. A connection that does not prove its token in time is closed.
- SyPi opens no network port for control. Signing in to a provider or an MCP server can open a
  short-lived one on `127.0.0.1` for the browser to return to.
- [ACP](acp.md) uses stdin and stdout. [Headless runs](headless.md) never approve on their own.

What it does **not** give:

- One user token serves every client. It cannot be named, limited to reading, or revoked alone.
- The token can answer permission requests. With `runtime.sandbox` off, the default, a model-run
  command can read it ([security](security.md#what-a-model-run-command-can-reach)).
- There is no encryption of its own, no rate limit per person and no record of which client did
  what. A local socket does not need them; a network one does.

[SECURITY.md](https://github.com/Synthryn/sypi/blob/master/SECURITY.md) says SyPi is not an OS
sandbox. A remote door would make that matter to strangers.

## Required before anything is built

1. **Off by default**, turned on only by the person at the computer, never by the model, a plugin or
   a file in a repository.
2. **Listen on loopback only.** Reaching it from elsewhere goes through something that already
   authenticates and encrypts, such as SSH port forwarding or a private network you run.
3. **A token per device**: paired at the computer, short-lived pairing code, named, listed,
   revocable one at a time, and expiring. Never in a URL that gets logged.
4. **Least rights**: reading, prompting and approving are separate grants. A new device only reads.
   "Always allow", settings, credentials and plugin installs stay at the computer.
5. **Browser guards**: check Host and Origin, accept only a fixed list of methods, and send no
   cross-site permission.
6. **Limits**: bound connections, request size and failed attempts, including before sign-in.
7. **Visible and recorded**: the computer shows who is connected, records what each device approved,
   and has one action that cuts all of them off.
8. An approval shows the whole command or diff on the small screen before it can be accepted.
9. A security review and tests for each guard above before release.

## Conclusion

A loopback-only, read-first client reached over SSH or a private network could be built safely with
the controls above. Listening on the network directly, or running a public relay, should not be
built: one mistake there gives a stranger a shell. Until the questions below are answered, the way to
use SyPi from another device is SSH.

Questions that stay with the owner:

- Is remote access wanted at all, given that SSH already works?
- May a remote device approve commands, or only read and send prompts?
- Is a relay or any hosted part acceptable?
- Who reviews the design and the code before release?
