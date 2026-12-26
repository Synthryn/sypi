# Security

SyPi enforces permissions in the runtime, not in the interface: the client asks, shows and
records, and the runtime decides. This is managed enforcement and **not an OS sandbox**; packages
and command servers run with your user's access. The full rules are in
[permissions](permissions.md); this page is what you see and set in the client.

## Secrets stay out of settings

Provider credentials, MCP environment values and ntfy tokens never live in a settings file.
Credentials are stored by the runtime under `<home>/state` (private, mode 0700 directories and
0600 files); `notifications.ntfyTokenEnv` names an environment variable rather than holding the
token; MCP variable values are stored by the runtime and kept out of approval and review text.

## Redaction

Secrets are masked in three places, each with its own switch (all on by default):

| Setting                | Masks secrets in                                                  |
| ---------------------- | ----------------------------------------------------------------- |
| `redaction.transcript` | The activity and tool results the runtime sends to the transcript |
| `redaction.log`        | Runtime logs and failure messages                                 |
| `redaction.display`    | This client's panels, such as permission arguments                |

Built-in shapes cover keys, tokens and passwords; `redaction.patterns` adds your own regular
expressions, whose matches are masked too. In an approval, the value of a secret-looking argument
shows as `approvals.redactMask` (`[redacted]`).

Secret-named keys (`password`, `secret`, `apiKey`, `credential`, `token`, `authorization`, also as
a suffix like `db_password` or `GITHUB_TOKEN`) are strict: whatever follows is masked. `Bearer
<value>` is value-aware: a value that looks like a credential (a known key prefix, a JWT, a long hex
string, or an unbroken run of 12 or more characters mixing letters and digits) is masked and the
word stays, while prose such as "send a bearer token in the header" is kept. `.env` files and
`--token` style flags stay strict.

`redaction.secretFiles` lists globs of files whose every value is secret (default `.env*`, `*.env`;
a glob without a slash matches the file name in any folder). In an approval's diff, in the tool
cards and in the originals of such a file, each value is masked, including the unchanged lines
around a change, while keys and comments stay visible. Only the display is masked; the file is
written exactly as approved.

Once a secret has been masked in a conversation, the same text appearing bare later in that
conversation is masked too, even where no pattern would recognize it. Only secrets of at least
`redaction.heldMinLength` characters (8 by default, 4 to 64) are matched this way, so a short
string is left alone.

The same applies to every secret the runtime itself holds: provider account tokens, plugin secrets,
and network and MCP credentials. They are masked wherever their text appears bare in text the
runtime produces (tool output, transcripts, model text, logs and provider failure messages), even
if no pattern recognizes them. A value that contains a quote or backslash is also masked in its
JSON-escaped form. Credentials kept in the owner-only file are masked from the start. Credentials
kept in the OS secret store are masked once this runtime has saved, rotated or read them: the
runtime never reads the OS store just to seed masking, so no extra keychain prompt appears. Changes
made by this runtime are picked up at once; changes other processes make are picked up after a
restart. The values are read inside the runtime only and are never logged or sent anywhere. Turn it
off with `redaction.storedSecrets`, which weakens masking.

Client panels (permission arguments and tool cards) have no access to the runtime's credential
stores, so they mask by pattern and by the secrets already seen in the conversation only. Plugins
that redact their own output (export, shell hooks) cannot see these stores either; they use the
patterns only.

## Approvals

When the agent asks to read or write a file, run a command or use a tool that needs consent, an
approval appears above the composer (slot `approval`). It shows what is asked, with the exact
arguments (`approvals.showArguments`, at most `approvals.maxArgumentLines` lines) and the scope a
lasting answer would cover. If several wait, the panel says how many more are queued.

| Answer            | Key    | Effect                                                           |
| ----------------- | ------ | ---------------------------------------------------------------- |
| Allow once        | Alt+W  | This request only                                                |
| Allow for session | Alt+Y  | This exact command again, without asking, until the session ends |
| Always allow      | Ctrl+G | This exact request from now on, across sessions                  |
| Deny              | Ctrl+X | Refuse                                                           |

For commands the runtime may also offer broader grants, each showing its risk before you choose:
**Always allow these arguments** (the offered argument positions may vary, in this folder) and
**Always allow this program here** (any arguments, in this folder; high risk). Choices the runtime
does not allow are disabled with the reason. An answer applies to the request it was shown for; a
retained control can never decide a replacement request. `approvals.enabled` hides the dock, and
every button label is a setting (`approvals.*`).

Some commands always ask a person, in every mode and whatever you have remembered: recursive
deletes of `/` or your home folder, force pushes, writes to a disk device, formatting commands.
`grants.commandDeny` refuses commands outright, `grants.commandAsk` always sends the commands you list to a person, `runtime.sandboxNetwork` can cut the network from sandboxed commands, `permissions.deniedPaths` keeps listed folders and
globs out of every file tool, search and command folder, `runtime.gitGuard` protects uncommitted changes
in a main checkout, and `runtime.commandSplitAnd` lets a remembered grant cover each piece of an
`&&` chain; see [Command safety](permissions.md#command-safety).

The file tools also ask before opening a dotenv file (`.env`, `.env.<name>`, `<name>.env`); see
[Dotenv files](permissions.md#dotenv-files). Commands that read a `.env` are not covered.

## Grants

**Permissions** (`grants.open`, or Settings → Grants) lists every permission a profile holds: what
it allows, where (this workspace or all), its mode (`these exact arguments`, `arguments matching a
pattern`, `any arguments (high risk)`), where it came from (`approved by you`, `starter set`,
`migrated`) and its revision. **Revoke** names the grant and revision you saw, so a revoke can
never hit something else; if the runtime does not answer, the page says the change is unconfirmed
and asks you to refresh. `grants.showRevoked` lists revoked grants too and `grants.listLimit` (50)
bounds the list. Starter grants offered at onboarding grant nothing until you confirm them.

## Network destinations, originals, receipts

- **Network destinations** (`destinations.open`) lists the hosts consented for fetch, search and
  the browser package, with their revisions.
- **Original output** (`originals.open`, or the button on a tool card) shows the stored original
  of a long tool output in windows of at most 8 KiB; the producer is not rerun. Originals are kept
  for a number of days you set (`originals.retention*`, applied at the next maintenance boundary).
- **Receipts** (`/receipts`) lists saved requests with their outcome and cost; a missing or
  damaged receipt never replays a request or replaces its outcome.

## Untrusted content

Output from MCP servers, fetched pages and browser reads is labelled untrusted in the interface
(`mcpContext.storedStatus`) and is not user authority: it cannot approve anything. Plugin and MCP
contributions only add surfaces and grant no authority of their own.
