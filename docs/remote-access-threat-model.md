# Threat model: reaching SyPi from another device

**SyPi has no remote client or server:** no web client, no server mode, and nothing that another
device connects to. It does have one remote path, [channel plugins](#the-remote-path-that-exists),
through which listed people start turns and approve commands. The rest of this page says what would
have to be true before a remote client or server is written. The [threat model](threat-model.md)
of SyPi as it is today still applies.

Logging in to the computer over SSH and running SyPi there ([phone and tablet](phone.md)) is not
remote access in this sense: SSH decides who gets in, and they get your whole user account.

## The remote path that exists

The Slack and Discord plugins connect out to the chat service. No port is opened on the computer. A
channel works only when its package is enabled and granted `channel`, and it routes only the people
listed in its `Senders` setting.

- A listed person's message becomes a turn of the open session that is not private, under the
  profile's usual tool and approval policy, as if typed at the computer. The reply is sent back to
  the chat.
- A person also listed in `Approvers` can **allow once or deny** a file or command approval of a run
  their message started. They can never allow for the session or save a grant. Plugin consent and
  MCP approvals stay at the computer.
- Each offer has a new single-use code, valid for 5 minutes and only in the conversation it was
  offered to. Three wrong codes void it. Both lists are read again when the answer arrives.
- An approval that cannot be shown in full (too long, redacted or cut) stays on the screen.
- Offers, answers and refusals are recorded.

What it does not give: **whoever holds a listed chat account is that person** to SyPi. A stolen
account of an approver can ask for a command and then approve it. The chat service and whoever runs
it see the messages, replies and approval summaries, and could act as a listed person. Private
sessions are left out: no channel message starts a turn in one, and neither its replies nor its
approvals go to a channel. To cut a person off, remove their id from the lists or disable the
plugin. Details: [remote approvals](plugin-reference.md#remote-approvals).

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
- Another account on the computer: a loopback port is shared by every account on it.
- Model output or tool results shown in a browser page, written to run script there or to send the
  conversation elsewhere.
- Whoever holds a stolen or shared chat account that a channel lists.
- Whoever holds a lost, stolen or shared phone, or a copied pairing link or token.
- The operator of a relay or tunnel, or anyone who breaks into it.
- A prompt injection that gets the model to open or widen the access itself.

## Ways in that a remote door would add

A listening port, the pairing step, the stored secret on the other device, every request that can
send a prompt, answer a permission request, change a setting or read a file, the pages served to a
browser, and any relay in between.

## What today's local-only design gives

- The runtime is reached through a Unix socket in a private state folder (mode 0700). On Windows it
  is a named pipe: every account can see its name, so the client makes the listener prove it holds
  the credential before sending one. There are separate tokens for the client, the model and
  plugins, readable by your user only. A connection that does not prove its token in time is closed.
- SyPi opens no network port for control. Signing in to a provider or an MCP server can open a
  short-lived one on `127.0.0.1` for the browser to return to. The browser plugin's
  [relay](browser-relay.md), off by default, also listens on `127.0.0.1` and has its own pairing
  token. Other accounts can reach these ports.
- [ACP](acp.md) uses stdin and stdout. [Headless runs](headless.md) never approve on their own.

What it does **not** give:

- One user token serves every client. It cannot be named, limited to reading, or revoked alone.
- A stolen client token lets its holder drive the runtime as your client does, including answering
  permission requests, for as long as that runtime runs and they can reach its socket or pipe. With
  `runtime.sandbox` off, the default, a model-run command can read it
  ([security](security.md#what-a-model-run-command-can-reach)).
- There is no command that replaces a token. The runtime makes new ones when it starts and removes
  them when it exits, so replacing one means stopping the runtime: quit every client and let running
  work end or stop it. This does not undo anything the holder already did or saved.
- Private sessions are saved like any other while SyPi runs, and erased only when it closes. A
  remote client would read them.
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

## The planned first step: a read-and-approve page

The proposed first step is an authenticated web page, served by the runtime on loopback, that reads
a session and answers approvals. Judgement: **it is not a small step, and approving should not be in
its first version.**

- Approving a command is running it. The page's token would be worth as much as a shell.
- The page shows model output and tool results. One escaping mistake lets that content answer the
  approval it came with. It would need text-only rendering, a strict content security policy and no
  remote images or links that load by themselves.
- Loopback is shared with other accounts, so the page needs every guard above from the start,
  including per-device tokens and rights that today's single user token cannot express.
- A phone cannot reach a loopback page without SSH forwarding or a private network. With either,
  SSH and the terminal client already work.

If it is built at all, build reading first. Channels already cover approving from a phone, within
the limits above.

## Conclusion

A loopback-only, read-first client reached over SSH or a private network could be built safely with
the controls above. Listening on the network directly, or running a public relay, should not be
built: one mistake there gives a stranger a shell. Until the questions below are answered, the ways
to use SyPi from another device are SSH and, within its limits, a channel plugin.

Questions that stay with the owner:

- Is remote access wanted at all, given that SSH already works?
- May a remote client approve commands, or only read and send prompts? (Channels already can, once
  you list an approver.)
- Is a relay or any hosted part acceptable?
- Who reviews the design and the code before release?
