# Runtime permission records

The private runtime journal owns profile permission records. Journal format 10
(`journal-candidate-v10-dispatch-evidence`) upgrades supported v1–v9 stores
transactionally. Profile-owned command approval modes were introduced in v5;
older binaries refuse formats above their supported maximum rather than reset
authority. Unknown/newer formats refuse.
The private `openJournal(...).grants` API is runtime-only, not an SDK authority API.
Use the canonical runtime-home journal for every workspace, not separate workspace
copies. Profile ids are durable principals: copying/importing a profile must issue
a new id and never copy these records.

## Selectors

Every match requires the original profile id, actual trusted workspace id, active
status, family and admitted operation. Workspace identities are not client cwd
strings. All-workspaces affects only that profile and accepts exact selectors only.

- Files enumerate `read`, `write`, `edit` separately. Exact paths and globs are
  normalized workspace-relative paths. Literal segments, `*` (zero or more segment
  characters), `?` (one segment character), and whole-segment `**` (zero or more
  segments) are supported. No absolute paths, empty/dot/parent segments, backslash,
  drive syntax, character classes or brace expansion in globs. Exact selectors
  treat `[]`, `{}`, `*` and `?` as literal filename characters. Paths are bounded
  to 1024 characters. Matching is lexical: dispatch still requires canonical resource,
  symlink/parent identity, revision and replacement checks.
- Commands bind a canonical absolute executable, relative cwd selector and admitted
  environment digest (not environment secrets). Exact argv and exact cwd is the
  default. `positions` admits a fixed arity of literal, finite enum or relative
  workspace-path constraints; no implicit trailing arguments. `program-in-folder`
  admits any argv in the selected cwd scope and is high-risk. Both broader modes
  require explicit risk confirmation and cannot be all-workspaces. A shell script
  is opaque argv, not a shell prefix matcher. Executable identity must still be
  revalidated; this store does not freeze dependencies or provide OS confinement.
- Plugin selectors bind origin, package id, reviewed digest, capability, namespace,
  target, destination and revision, all exactly. Irrelevant dimensions must be given
  a runtime-defined explicit identity, not omitted/wildcarded. The admitted ceiling,
  installation/generation and live lease checks remain separate requirements.
- MCP selectors bind configured server/account identity, tool, reviewed schema and
  exact arguments digest. Metadata annotations confer no authority.

Selector JSON has closed keys. Digests/references must be computed by the runtime
from final admitted values. Never put credentials in selectors or expose potentially
secret-bearing argv in settings projections.

## Consent, epochs and revocation

The runtime registers an immutable pending offer binding approval/consent ids,
authenticated user origin, original execution/config, operation digest, displayed
selector/scope/risk revision and expected profile epoch/incarnation. Registering is
not consent. `resolve` compares that offer and the current epoch in one SQLite
transaction, writes a consent receipt and (for workspace/all-workspaces) a grant,
and removes the pending approval. Identical retries return the original receipt,
even after revocation, without recreating authority. Conflicting replies and stale
pending epochs refuse. All-workspaces and broader command offers require explicit
high-risk confirmation. `deny` and `once` do not create grants. A once receipt is
history only, **not a replayable dispatch token**; the effect owner must enforce its
runtime incarnation, deadline and single-use claim.
File reads also require this consent when no matching grant exists. Their pending
decision is presented in the approval view, including while another profile is
selected; the decision remains bound to the original execution.
After restart, an identical once/deny reply may read the committed approval history
without dispatching again. Explicit Resume reloads current profile authority before
comparing the frozen incarnation and epoch; a changed authority still refuses.

Persistent creation increments the profile epoch. Revocation compares epoch and
grant revision, increments both and keeps the revoked row as a tombstone. Runtime
callers must synchronously fence live work before awaiting persistence; a persistence
failure must retain the live denial. Notify clients only after committed success.
Every dispatch must recheck current epoch/revision after awaits and before effects;
a successful selector match does not bypass hard denials or manual-only gates.
Persistent human consent is an explicit exception to Always ask for matching
commands; Auto-approve still independently reviews them. Manual-only requirements,
hard denials and unavailable enforcement override every mode and remembered grant.
A command-mode change belongs to the profile selected when it was requested.
Switching profiles while that change is being saved does not transfer its mode to
the newly selected profile.

Legacy configured command sources are recorded by stable source id, executable,
directory, manual-approval flag and configured/revoked/migrated status. Recording
never creates a grant. Revoked/migrated sources cannot return to configured status;
trusted migration must separately select original ownership and explicit selector.

Durability means committed SQLite transaction/reopen, not physical power-loss
resistance. The stored authority incarnation is retained on reopen. A restored
backup also restores its incarnation: backup detection/reconciliation must be done
by the runtime owner before using a restored store; this module cannot detect an
out-of-band rollback. Never use an old receipt or backup to resume/replay an effect.
Corrupt/unreadable storage errors propagate, not permissive defaults. This record
layer connects private file/command, MCP and plugin consent routes and their actual
effect owners. Four-choice presentation and starter setup have separate owners.

## Private service and client APIs

Only authenticated private user connections may call these routes. Models, plugins,
reviewers and project configuration cannot choose a principal or mint an offer.

- `client.approval.offers.get {approval}` and
  `client.command.approval.offers.get {target}` return runtime-issued selectors,
  the original admitted profile/workspace, authority incarnation/epoch, display
  revision and default exact offer id. The adapters remain separate.
- The existing `client.approval.decide` / `client.command.approval.decide` accept
  `deny | allow-once | always-workspace | always-all`. Persistent decisions must
  echo `offerId`, `revision`, `expectedEpoch`, and `highRiskConfirmed` alongside
  the exact displayed `approval` / `target`. They cannot supply a profile, scope
  or selector. Deny/once may send only the exact operation and decision; they
  never grant reusable authority. The client peer fetches and validates the offer
  for those choices too.
- A file edit or replacing write whose change has several separate hunks can be answered
  change by change. The approval's `preview.patch` carries one `@@` block per hunk, in
  order; `preview.masked` lists hunks that hide a secret. `client.approval.review
  {approval, selection}` (`selection = {accepted: [hunk], edits: [{hunk, text}]}`, hunks
  zero-based, edits only on accepted hunks) returns `{digest, review}`: the runtime
  recomputes the hunks from the file at the approved revision, rejects a selection that does
  not fit (stray or repeated hunks, nothing kept, a rewrite of a masked hunk), keeps the
  resulting text in memory and names it by a digest over the replacement digest and the
  selection. Only an `allow-once` decision that carries that digest as `selectionDigest`
  applies it; any other digest, or the digest on another decision, is refused, and a decision
  with no digest drops the kept selection and applies the whole replacement as shown. The
  kept text is checked like the model's own and written under the same revision check; the
  model's tool result gains `review`, which says which hunks were applied, rejected and
  rewritten. `RemoteProfilePeer.reviewApproval` and `decideApproval(..., selectionDigest)` carry
  this; the client settings are `approvals.review*`.
- Command offers default to exact argv/cwd/environment binding. For normalized
  relative path arguments, separately displayed per-position sibling-path patterns
  retain fixed arity and all other literals. No path patterns are offered for a
  command that names a shell or interpreter, and a saved one does not match it.
  Program-in-folder permits arbitrary argv and is explicitly high risk. Broader
  selectors cannot receive all-workspaces offers. All-workspaces exact offers and
  broader workspace offers require explicit risk confirmation. A command with
  redacted or truncated parts can only be allowed once or denied, and the client
  is told why persistence is unavailable;
  unredacted secret-bearing argv is not written to consent/grant projections.
- `client.profile.grants.list {profileId}` returns incarnation, epoch, grants with
  exact selector/scope/status/revision, and disclosed legacy configured sources.
  `client.profile.grants.revoke {profileId, incarnation, expectedEpoch, grantId,
  expectedRevision}` compares the displayed identity and returns the committed
  snapshot. Neither route switches the active run's profile.

`RemoteProfilePeer` exposes `getApprovalOffers`, `getCommandApprovalOffers`,
`listProfileGrants`, and `revokeProfileGrant`; persistent decision methods require
the displayed offer choice. Parsing rejects changed scope, offer identity, stale
epoch and mismatched grant revisions. Clients receive `runtime.consent.resolved`
and `runtime.grants.changed` only after the consent transaction commits, including
epoch and grant revision; of a decision in a private session only its own windows
receive the first. An identical retry reconciles a lost response without
creating another grant; a conflicting reply loses the journal CAS. Reconnect
within the same runtime may retry the retained displayed decision. Restart does
not resume an old operation or turn a receipt into a dispatch token.

MCP uses `runtime.mcp.approval.pending`, parsed by `parseMcpApprovalPending`,
and `getMcpApprovalOffers` / `decideMcpApproval` on the private peer. Its offers
disclose unknown remote effects and data sent to the configured server.
Admitted MCP work retains its original authority snapshot: later grants cannot
silently authorize it. Only an exact invocation approval refreshes that claim.
A producer-proven refusal before POST is denied, not an unknown external effect.

Create a local starter with `createProfile(name, "General" | "Review" | "Planning")`.
`getStarterOffer(profileId)` issues a workspace-only setup offer;
`confirmStarter(displayedOffer)` explicitly confirms exactly its selectors in one
consent-store transaction. General offers read `**` and write/edit `src/**`;
Review offers read `**`; Planning offers none. Import and copy never grant access
or establish starter eligibility. Offers and unconfirmed starter eligibility last
only for the creating runtime; committed grants survive restart.
Grant list records disclose `source`: manual, starter, or legacy-migrated.

Consent/grant creation has one journal transaction. The existing operation
approval receipt is subsequently committed through its existing owner before
settling the effect; failure there remains fail-closed and a retry reconciles
the already committed consent. File/command consumers retain the original profile,
workspace and authority epoch at admission. A matching persistent file grant skips
only the consent prompt, never symlink/resource, parent or expected revision guards.
An otherwise eligible read without consent uses the same four-choice channel.
Configured file policy remains an admission ceiling; consent cannot expand it.
Revoking a configured file ceiling also denies its pending consent-bound requests,
including requests still registering after a filesystem check.
Selected Skill reads also require matching read consent before model consumption.
Persistent commands skip the prompt in Always ask, still use the independent
reviewer in Auto-approve, and remain permission-bound in Approve all.

Revocation fences pending decisions and queued claims synchronously, before its
SQLite acknowledgement. Failed persistence retains the fence. Dispatch checks the
retained epoch immediately before spawn/publication, and a changed epoch requires
fresh admission; it cannot silently borrow another grant. Already dispatched
effects retain truthful completed/unknown outcomes rather than claiming rollback.
Revoking a command grant stops the profile's stdio MCP servers; the next message
starts those that were in use and asks again if needed. Revoking other grants
leaves them running.
Once approvals bind the exact execution and action/revision digest, are claimed
once in the live runtime, and cannot be resumed from an old receipt after restart.
Retained file originals accept both legacy grant receipts and exact consent-bound
receipts. Consent-bound retrieval requires a still-current original live claim or
a current persistent read grant for the original profile and workspace, plus the
configured read ceiling. Restart or an epoch change does not reconstruct once
authority from stored bytes; retrieval never reruns the producer.

`client.command.approval.mode.set {mode}` persists the selected profile's mode.
Queued work keeps its admitted mode; switching profiles does not transfer it.
Reviewer selection remains separately supplied by trusted runtime configuration.

## MCP tool consent

Selected MCP tools require original-execution consent even when discovery is
enabled and the configured source is current. The trusted catalogue scope supplies
`serverIdentity`: a credential-free digest of the exact endpoint or launch
configuration, configuration revision and account reference. An absent identity
fails closed at the consent boundary; tool metadata cannot supply it. Changing
any of these inputs requires a different identity. User approval to install or
launch a server remains separate and is not granted by tool consent.

`runtime.mcp.approval.pending` carries the exact original execution, tool,
immutable arguments, selector and binding. Authenticated user clients obtain the
four choices through `client.mcp.approval.offers.get {approval}` and answer through
`client.mcp.approval.decide`, using the same decision/offer fields as file consent.
MCP offers are exact server + tool + reviewed descriptor/schema + arguments digest;
all-workspace consent is offered only for that exact selector. They use the same
profile grants list/revoke routes. MCP approval presentation is a separate client
consumer; discovery/source authorization callbacks never substitute for consent.

The runtime captures final arguments before awaiting the decision and intersects
the resulting live claim with the original source guard immediately at send.
Modern HTTP also checks that claim inside the transport immediately before POST.
Revocation fences pending and future dispatches; completed effects are not undone.
A reconnect may reuse a persistent grant only for the same configured identity,
reviewed schema and exact arguments. It cannot replay an old once receipt. A
changed schema or arguments requires a fresh decision.
Provider requests with no selected Skill content do not borrow file authority;
remembering MCP consent therefore does not invalidate an unrelated empty Skill
snapshot. Actual file effects and selected Skill content retain their original
grant guards.

## MCP resource and prompt consent

Private-user context retrieval uses the separate `mcp-context` selector. It binds
configured server identity, `resource.read` versus `prompt.get`, exact URI/name,
argument digest, reviewed declaration binding and selected protocol revision.
A tool grant, a server annotation, another profile, changed arguments or an old
declaration cannot substitute for that selector. Deny, Once, Workspace and Always
use the existing issued-offer/epoch/revocation machinery; no extra authority
store or permissive default is introduced.

`runtime.mcp.context.approval.pending` belongs only to the authenticated requesting
connection and its original operation/source reference. It does not manufacture
an active model/child Stop target or enter the model tool-approval queue.
The UI uses `getMcpContextApprovalOffers` and `decideMcpContextApproval`; their
private MCP offer/decision routes still admit only the exact pending target.
Only the initiating connection can cancel that pending context operation.

Intent/result receipts and original bytes retain the admitted profile/source.
Before send, both the current grant and source are checked; cancellation,
disable/config replacement and stale UI callbacks cannot retarget new calls.
Known completion is not rollback, and unknown outcomes are never retried
implicitly. Original reads require the same current retained-consent policy as
other stored effects. They never call the server, and revocation/unavailable or
expired data is not silently replaced with a new read.

Returned resource text, binary data, links and prompt `user`/`assistant` roles
remain untrusted server data in the preview; none is automatically promoted to
user instructions, model context, commands or follow-on permission. Loading
metadata and selecting a row do not retrieve resource/prompt content. There is
no automatic subscription, input-required continuation or link/icon fetch.

## MCP project file

`mcp.readProjectFile` (off by default, sensitive) lets the runtime read the workspace's
`.mcp.json`. A listed server is not run, and cannot enable itself: saving one needs an approval of
its exact command and arguments (or address) through `client.mcp.projectFile.approve`, which holds
only while the file still lists the same digest. The saved server is disabled and its first launch
still goes through the command approval above. Environment and header values in the file are
never taken, and a command path relative to the workspace is rejected.

## MCP workspace folders

A connected MCP server may ask for the workspace folders (`roots/list`). `mcp.roots` is `ask` by
default: the exact folders (the workspace and added directories) are shown with the server's name,
and the answer holds per server and profile until the runtime restarts. Nothing is shared when the
question is dismissed, times out or no client is attached. The setting is sensitive and cannot
come from a project file. Sharing paths grants no file access.

## Plugin effect consent

Inherit-profile effects use the same original-profile grant store and four choices.
Admission is eligibility, not permission to dispatch. Side-effect-free preparation
asks through `runtime.plugin.approval.pending` with the exact action identity,
original execution, selector, serialized exact operation and operation binding. Trusted user clients fetch
`client.plugin.approval.offers.get {approval}` and answer
`client.plugin.approval.decide` with the same displayed offer fields as file/MCP
consent. `RemoteProfilePeer` parses these notices through `onPluginApproval`,
fetches `getPluginApprovalOffers`, and validates `decidePluginApproval` receipts.
Plugin/model connections cannot create consent; installation is not inherited
profile consent and no package gets a default grant.

A tool marked read-only still asks: read-only says what it does, not that it runs unasked. A grant
saved for a tool covers that tool with any later arguments, unless the package declares that it asks
on every call.

Selectors include the authenticated origin/package/digest/capability and exact
namespace/key, registration/target, or destination/revision/method. All-workspace
offers require exact selectors and explicit high-risk confirmation. Each execution
claim also fixes the effect arguments, action revision, original run/configuration
and monotonic deadline. A persistent consent transaction advances the epoch; only
its validated receipt can issue a fresh claim for that epoch. Other epoch changes
still refuse. Revocation synchronously invalidates pending and prepared claims
before persistence, without undoing already dispatched effects. Profile switching
does not retarget a request. Declared-mode packages retain their install-time
manifest ∩ grant ∩ current-epoch boundary.

Offline mode is not consent: while `client.runtime.policy.set` has `offline: true` (the trusted
client's `privacy.offline`), the plugin effect ledger refuses every `network.request` as
`unavailable` before any approval is asked, and the network backend refuses one admitted just
before the switch. Grants are untouched, so turning offline mode off restores what was consented.

## Legacy configured command authority

The grants list discloses **legacy configured authority** separately in
`legacySources`, with executable, directory, manual gate and status. Configuration
is not silently converted to remembered consent or attributed to the active profile.
`client.command.grant.migrate` is an explicit authenticated settings action taking
`profileId`, `sourceId`, `selector`, `scope`, `incarnation`, `expectedEpoch` and
`highRiskConfirmed`. Select an explicit destination profile/workspace and review the
selector's argv/environment breadth. `RemoteProfilePeer.migrateLegacyCommandGrant`
retains that displayed identity. The grant and legacy migrated tombstone commit
together. `client.command.grant.revoke` also persists a legacy source tombstone;
unchanged startup configuration cannot resurrect a revoked/migrated source.
Changing a legacy source's definition requires a new source id, not reuse of its
old tombstone. This is managed enforcement, not an OS sandbox.

## Denied paths

`permissions.deniedPaths` (Settings, Grants, `~/.ssh,~/.aws,~/.gnupg` by default) is a comma-separated list of folders and
globs the agent can never touch, whatever a grant, a remembered answer or an approval mode says.
Like `grants.commandDeny` it is a sensitive setting: only your own files set it, so a project file
cannot empty it. The runtime reads it at start.

- **Entries.** A relative entry is under the workspace root; `~` is your home folder; an absolute
  path is used as written. A folder covers everything below it. An entry with `*`, `?`, `[a-z]` or
  `**` is a glob over the whole path (a relative glob over the path under the workspace, and a
  relative glob with no `/` matches that name at any depth, like the glob tool); a match covers
  what is below it. A plain relative name with no `/` and no glob character (`.env`) also matches
  at any depth. Entries are separated by commas, so a glob cannot use `{a,b}`.
- **Case.** On macOS and Windows, where volumes are case-insensitive by default, entries and paths
  are compared ignoring case (`SECRETS/KEY.PEM` is refused for `secrets` or `*.pem`), even on a
  case-sensitive volume there; on Linux case matters.
- **Links.** Both the entry and the path asked for are resolved to their real location first, so a
  link into a denied folder is refused, and so is a link that points at a denied entry.
- **Refused.** Reading a file, a directory listing or an image, search, edit, write, every file in a
  patch set (nothing in the patch is applied if one is denied), a command whose working directory
  is inside a denied path, and a plugin's `workspace.write`, `workspace.open` and network upload or
  download file (the failure is `path-denied`). The agent is told the path is on the list.
- **Left out.** Directory trees, `glob` results and workspace search skip denied files and folders
  without saying so.
- **Limits.** This is managed enforcement in the runtime, not an OS sandbox: a command the agent is
  allowed to run can still reach a denied path by an absolute argument or a script. Pair it with
  the command deny list or an OS sandbox when that matters.

## Dotenv files

The file tools (read, search, edit, write, and each file in a patch set) ask before they open a
dotenv or secret file: `.env`, `.env.<anything>`, `<anything>.env`, `.envrc`, `.netrc`, `.npmrc`,
`.pypirc`, `.git-credentials`, `.dockercfg`, `.docker/config.json`, `.kube/config`, `kubeconfig`,
SSH private keys (`id_rsa`, `id_ed25519` and the like) and `*.pem`, `*.key`, `*.p12`, `*.pfx`.
Names ending in `.example`, `.sample`, `.template` or `.dist` are templates and are not asked about. The card
names the file from the workspace folder, or by its whole path when it lies outside, and offers
exactly four choices: **Yes** (this once), **No** (refuse this call), **Always** (allow dotenv
files from now on) and **Never** (refuse them from now on).

`permissions.envFiles` (Settings, Permissions, `ask` by default, a sensitive setting read at start)
changes that: `allow` and `deny` never ask, and win over a remembered Always or Never. Under `ask`,
a remembered Always or Never is used without asking. The runtime keeps that answer in its own state
folder, in `settings/env-files.json`; delete the file to be asked again.

With no one to ask (no client attached, a background run, a timeout, a skipped or cancelled
card) the file is refused, and the agent is told it needs your approval and that
`permissions.envFiles` allows it. Denied paths are checked first. Commands that read a `.env` (`cat
.env`) are not covered; the command rules and approvals apply to them.

## Tool approval rules

`tools.approval` (Settings, Grants, empty by default) is a comma-separated list of `glob=mode`
entries that decide, per tool, whether a call is refused or needs your approval. With no entries
nothing changes. Like `permissions.deniedPaths` it is a sensitive setting: only your own files set
it, and the runtime reads it at start.

- **Names.** A built-in tool by its name (`command`, `read`, `write`, `edit`, `search`,
  `workspace_search`, ...), an MCP tool as `mcp.<server>.<tool>`, a plugin tool as
  `<package>.<tool>`. `*` and `?` are wildcards (`mcp.*`, `github.*`).
- **Modes.** `deny` refuses the call and tells the model the tool is set to deny. `ask` asks you
  before each call, even for a tool that would not ask; with no one to ask, the call is refused.
  `allow` changes nothing: it never skips a safety refusal, the denied paths, the command rules or
  an approval the call already needs, and it does not make a call skip your approval mode.
- **Which rule.** The rule with the most literal characters wins; on a tie the later entry wins
  (`*=ask,read=allow` asks for everything but `read`).
- **Commands.** `command` keeps its own approval; `ask` adds nothing there, `deny` refuses it.

## Always confirmed

Some things are asked even when a saved permission would cover them:

- A file tool writing under `.git/` or the SyPi settings folder, or touching a file that has a
  second name (hard link).
- A path pattern ("positions") permission is offered only for programs that read data, and does not
  answer for a symlink or a path that does not exist.
- An "any arguments" permission expires 30 days after you save it.

## Command safety

These rules catch mistakes. They are not a security boundary; use an OS sandbox or a separate
account for untrusted work.

Four rules sit in front of the command approval modes. The rules read commands inside `sh`,
`bash` or `zsh -c '...'`, `eval`, `trap`, `alias` and `timeout`, and the operands after a `-c`
script, with scripts nested up to three levels; `env`, `nohup`, `time` and similar wrappers,
leading `VAR=value` words and git's global options (`git -C dir push`) are looked through. On
macOS, program names match regardless of case.

- **Deny list** (`grants.commandDeny`): comma-separated argv prefixes, program first (`git push`,
  `rm -rf`, `/usr/bin/curl`). An entry matches when the command starts with exactly those words;
  there are no wildcards or regular expressions. A bare program name matches the program from any
  folder; a name with a slash must be that exact path. A matching command is refused outright, with
  the pattern named, before any allow grant, remembered grant or approval mode, including Approve
  all (danger). A similar command that does not start with the prefix is not affected.
- **Always-ask list** (`grants.commandAsk`): the same argv-prefix syntax and matching as the deny
  list, including scripts run with `sh -c`. A matching command always goes to a person, in Always
  ask, Auto-approve and Approve all (danger) alike, and no remembered or persistent grant skips the
  question. It is treated like a critical command: the approval says it matches the always-ask
  pattern, offers no session or lasting answer, and an unattended run refuses it. A command that
  also matches the deny list is refused.
- **Critical commands** (always on, not a setting): the runtime always asks a person before it
  runs a command whose argv has a dangerous shape, in Always ask, Auto-approve and Approve all
  (danger) alike; no remembered or persistent grant skips the question, and the approval says why
  it was asked. Unattended runs refuse such a command. The shapes are: `rm` or `chmod`/`chown`/
  `chgrp` with a recursive flag on `/`, `~`, `$HOME`, the home directory, `/*` or a top-level
  system folder (`/usr`, `/etc`, `/Users`, ...), including targets named relative to the working
  folder or to a folder an earlier `cd` in the script names; `rm --no-preserve-root`; `find` with
  `-delete` or `-exec rm` on one of those folders; `tee`, `shred`, `truncate`, `cp` or a `>`
  redirection that writes a disk device; `git push` with
  `--force`, `-f`, `--force-with-lease`, `--force-if-includes`, an abbreviation such as
  `--force-w`, or a `+refspec`; `dd` with
  `of=/dev/...`; `mkfs*`, `newfs*`, `wipefs`; `diskutil erase*`, `zero*`, `secureErase*`,
  `partitionDisk`, `reformat`; `shutdown`, `reboot`, `halt`, `poweroff`. An ordinary command is
  unaffected. The match reads the argv, not intent: a command that does the same through a
  program not listed here is not recognized, so this complements the approval modes and the
  deny list. The approval panel draws the reason as a line of its own
  (`approvals.criticalLabel`) and offers no session or lasting answer for such a command.

  Coverage: the gate, the deny list, the always-ask list and the git guard look through the
  wrapper programs `env`, `command`, `exec`, `nohup`, `time`, `timeout` and `nice`, including
  their options and option values (`nice -n 10 git push --force` reads as `git push --force`),
  and through the scripts of `sh`, `bash`, `zsh`, `dash`, `ksh`, `mksh`, `csh`, `tcsh` and
  `fish` run with `-c`, including command substitutions. A wrapper option that is not on the
  wrapper's known list (`env -S`, say) cannot be read, so the command is treated as critical and
  asks a person. So do `xargs`, `parallel`, `watch`, `setsid`, `flock`, `busybox` and similar
  programs that start another one, `find -exec`, a program name built from a variable,
  substitution or glob, text piped to a shell, and anything nested too deeply or unreadable.
  `sudo`, `su`, `doas` and `pkexec` are refused. Not followed: what an interpreter runs
  (`python -c`, `perl -e`, `awk`), script files (`bash x.sh`, `source x.sh`), `make --eval`,
  `BASH_ENV`, commands given to `ssh`, existing git aliases, and a `cd` before git.

- **Git guard** (`runtime.gitGuard`, off by default): in a main checkout (not a linked worktree) it
  refuses `git stash` (except `list` and `show`), `reset --hard`, `clean` (except a dry run),
  `restore` (except `--staged` alone), `checkout` (except `-b`/`-B <name>`), `reset --merge`,
  `switch -f`/`--discard-changes`, `rm -f`, `read-tree --reset` and `checkout-index -f` while the
  checkout (also one named by `-C`, `--git-dir` or `--work-tree`) has uncommitted changes (for `clean`, untracked files count). A linked worktree, a clean tree and
  a folder outside any repository are not guarded. `runtime.gitGuardAllow` lists git commands
  without the word `git` (such as `stash pop`) that skip the guard; `runtime.gitGuardDeny` lists
  commands (such as `rebase`) refused in a main checkout even when it is clean. The deny list
  wins over the allow list. Both lists are argv prefixes like the deny list above.
- **Command sandbox** (`runtime.sandbox`, `off` by default): `workspace` wraps every command the
  `command` tool starts in an operating-system sandbox. A plugin whose manifest declares that it starts programs runs in it as a whole ([security](security.md)), so hooks and checks are held too. `readonly` is the same but with no write
  access to the workspace or any git directory, even one that lies in a temp folder (so `git commit`
  fails); commands write only in the
  temp and cache folders below. `auto` behaves as `workspace` where the platform tool exists and
  runs commands unsandboxed where it is missing or the platform is unsupported; `workspace` and
  `readonly` refuse commands there instead. Commands can read the filesystem except the
  credential folders listed in [security](security.md), but write only in the workspace (for an isolated subagent, its copy), the temp folders (the system
  temp folder, `/tmp`, `/var/tmp`, and on macOS `/private/var/folders`) and the cache folders
  `~/.cache`, `~/.npm` and, on macOS, `~/Library/Caches`. A write anywhere else fails inside the
  command. macOS uses `/usr/bin/sandbox-exec` with a generated profile; Linux uses `bwrap`
  (bubblewrap) from `PATH`. Background jobs and commands that move to the background are wrapped
  the same way. Network access is not restricted unless `runtime.sandboxNetwork` is `block`: then
  sandboxed commands get no network (macOS denies `network*` in the profile, so Unix sockets to
  local services may still work; Linux gives the command its own empty network namespace). It does
  nothing for commands that are not sandboxed. Git works inside the `workspace` sandbox: the repository's git
  directory and common directory (found from the workspace, so an isolated worktree copy or a
  subfolder workspace works too) are writable. Git later runs some of what is in them outside the
  sandbox, so these stay read-only: `hooks`, `config`, `config.worktree`, and for a linked worktree
  `commondir`, `gitdir` and the `.git` file, every file that configuration or your own takes in by
  `include` or `includeIf` from inside a writable folder (a command is refused when one is named by
  a link there), plus the same `hooks` and `config` of every submodule
  git directory under `modules/` and a `core.hooksPath` folder that lies inside the workspace or a
  git directory (as `git config --get core.hooksPath` resolves it at start, includes and global
  config honored). Every other linked worktree's folder under `worktrees/` is covered too: its
  `commondir`, `gitdir` and `config.worktree` are read-only and the folder cannot be renamed. The
  git folder itself, `worktrees` and the submodule folders cannot be renamed or replaced, so a
  command can commit but cannot plant a hook, set `core.fsmonitor`, repoint another worktree, or
  swap in a copy of `.git`. Linux creates a missing
  `.git/hooks` and an empty `config.worktree` before starting so they can be bound; a missing
  submodule folder or hooks-path folder that appears later cannot be protected there. A missing file
  that git configuration includes from inside a writable folder is created empty there for the same
  reason. In the repository's working folder SyPi adds it to `.git/info/exclude`, so git does not
  list it; take that line out if you later want to commit the file. Plain folder and file entries
  of `permissions.deniedPaths` that exist at start are hidden from a sandboxed command at their
  resolved location in the main workspace: a folder cannot be read or written (on Linux it is
  replaced by an empty read-only folder with mode 000), a file cannot be written (on Linux it is
  covered by a read-only bind of `/dev/null`; a read may fail or give nothing, do not rely on
  either). Bare names that match elsewhere, glob entries, entries that appear after start
  and isolated copies stay enforced only by the runtime's own tools. A folder that
  holds a hidden one cannot be renamed. On macOS the profile also denies Apple events, opening apps
  (`open`) and the Keychain, so tools that keep their login there (such as `gh`) are signed out in
  a sandboxed command. Container engine sockets (Docker, Podman and similar) and those of
  terminal servers (tmux, screen, Zellij, WezTerm, kitty) are closed on both systems whatever
  `runtime.sandboxNetwork` says, so `docker` does not work in the sandbox, and tmux only with a
  socket of its own (`tmux -S ./t.sock`). On macOS a folder above a hidden one cannot be cloned
  (`cp -c`), and app preferences (`defaults write`) cannot be changed. On Linux bwrap runs with `--new-session` and `--die-with-parent` (the
  folder hiding needs bubblewrap 0.5 or newer). Not covered: a repository the command itself
  creates (a nested `.git` folder or gitlink that a parent `git status` recurses into, and
  a worktree it adds with `git worktree add`) is not protected, since it did not exist at start;
  other files in your home folder stay readable, and a command can still ask a service that runs
  outside the sandbox and is not named here to act for it (on Linux, one reachable through another
  mounted socket; on macOS, other services reachable by Mach lookup). The host's own inspection and diff of an isolated worktree refuse
  one whose common directory no longer leads back to its repository; it still trusts the
  repository's config and the worktree's `.gitattributes`. When the mode is `workspace` and the
  tool is missing (or the platform is another one), commands are refused with the reason and are
  never run unsandboxed: install bubblewrap (`apt install bubblewrap`), or set `runtime.sandbox`
  to `off`.
  Turning it off weakens protection, so a project file cannot set it.
- **Chained commands** (`runtime.commandSplitAnd`, off by default): when a command is
  `sh|bash|zsh -c '<script>'`, the script is split on `&&`, quotes respected, and each piece is
  looked up against your remembered grants like an ordinary command (the program is found on the
  command's `PATH`). The command runs without asking only when every piece has a grant; one
  piece without one asks for the whole command. A script with `;`, `|`, a lone `&`, a
  redirection, `$(`, a backtick, a variable, a wildcard or another expansion is not split: it is
  one command, covered only by a grant for exactly that script. With the setting off, the whole
  argv is the only thing a grant can match. A chain containing `cd`, `pushd`, `popd`, `export`,
  `source`, `.`, `alias`, `set` or `unset` is not split either, because those change what later
  pieces run in: it is one command needing its own approval.

All three settings and the deny list are sensitive: a project file cannot set them. They are read
when the runtime starts.

An external agent can run commands itself. SyPi can only judge what it reports when it asks
for permission; when such a command cannot be read, a person is always asked.

## Client permissions

File and command approvals appear in the approvals dock above the composer (slot `approval`)
with the original profile/workspace and runtime-issued future selectors. Deny and Allow Once
affect only the displayed operation; Allow for this session grants a session-scoped command
grant. Remembered workspace consent uses the selected selector; all-workspaces consent is
offered only for an exact runtime-issued selector and requires a separate high-risk
confirmation. Command granularity defaults to exact argv/cwd/environment; runtime-offered
positional patterns and program-in-folder show their broader risk before selection. Disabled
persistent choices explain the runtime restriction. Retained controls cannot decide a
replacement request.

Open Settings → Grants (or the **Permissions** palette entry) to inspect selector, scope, status,
revision, consent receipt identity and risk. Revoke compares the displayed grant
id/revision and authority epoch. Changes apply immediately, not when saving a profile
draft, and inspecting an inactive profile never switches admitted work's owner.
Refresh reloads runtime state; failures remain visible rather than implying success.
**Forget all remembered approvals** revokes every active grant of the viewed profile one by one,
after a confirm that shows the count (`grants.allowForgetAll` turns the button off). Each revoke is
checked like a single one, so a grant that changed meanwhile is reported and the rest is left; the
notice says how many were forgotten. There is no slash command for it.
The **Tools** card on the same page lists every tool the agent can be offered, each with an on/off
button that writes `tools.allowed` (empty means all tools). A tool that is off is withheld from
the model, whatever it is allowed; turning `command` off also withholds `wait`, and the last tool
left on cannot be turned off. The choice applies when the runtime next starts, and
`--tools a,b` sets it for one run. The setting does not grant anything: an enabled tool still asks
for the grants and approvals it needs. There is no slash command for it.
Legacy configured commands retain their arbitrary-argv disclosure. Their explicit
migration chooses the viewed destination profile, workspace identity and validated
command-selector JSON; confirmation disables the legacy source through the runtime.

Portable starter documents and profile imports contain no persistent consent.
Create a General, Review, or Planning starter in Profile Settings to review its
runtime setup offer and risk. Confirm starter grants explicitly to create local
authority; Skip creates none. Permissions → Grants identifies each grant's source
as manual, starter, or legacy-migrated.

MCP tool approvals use the same four choices, disclose the original execution and
runtime selector, and require high-risk confirmation for all-workspaces grants.
File and command decision controls stay outside scrolling details. An unknown
decision response stays fenced until trusted runtime reconciliation rotates the
controls and reloads offers.

In Full, Minimal and Zen presentations, inherit-profile plugin effects use a host-owned
approval view, never plugin-rendered consent. It shows the package, capability,
exact target/destination, operation and runtime-issued selector/risk with the same
four choices and fixed action footer. Trusted plugin resolution (including abort
or revocation) clears the exact pending target; lost responses reload offers and
rotate controls rather than replaying a retained decision.

## Owned process completion

The direct process runner reports one terminal classification. Its execution
deadline reserves a separate cleanup budget within the whole invocation ceiling;
an exit at the execution deadline is `timed_out`, even with exit code zero.
Repeated cancellation or session Stop requests cannot replace the settled result.
Retained stdout and stderr have independent byte caps and truncation flags:
`exited` describes process completion, not completeness of captured output or
command success. Check exit code, cleanup and both truncation flags as well.

`tests/unit/runtime/commands/process-runner.test.ts` covers pipe-synchronized
exit immediately before/at the logical deadline, the real deadline timer,
repeated cancellation and an unrelated responsive peer. Its cleanup evidence is
POSIX process-group-only and does not certify detached descendants. The Windows
job object that holds a command's processes is tested only by the Windows CI job
(`tests/windows/commands.test.ts`); native Windows is not yet available. Configured-shell support
remains an owner decision, not a capability established by these direct-executable tests.

## Cross-layer acceptance limits

`tests/integration/profile-grants.test.ts` exercises the private authenticated
client, real runtime, filesystem/command effects and SQLite close/reopen boundary
with a controlled provider. Restart means closing and reopening the service, not
power-loss recovery. Workspace switching restarts the service against another
trusted workspace using the same runtime home. Recorded completed admissions
remain available through recorded-history APIs; a fresh foreground projection is
not automatic restoration or replay of the previous session.

The unavailable-enforcement case removes the admitted filesystem root before
dispatch. It does not qualify missing platform safe-open flags, an OS sandbox or
malicious same-account confinement. Revocation stops pending work and preserves
completed history, rather than undoing effects. An interrupted turn can pause the
queue pending explicit user continuation; the acceptance journey continues it
before admitting its independent unavailable-root probe. Tool-result assertions
identify the exact call, since later provider requests also contain retained history.
