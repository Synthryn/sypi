# SyPi will not start

Get past a start that fails, hangs, or comes up with something already broken.

Check the runtime first. SyPi needs Node 22.19.0 or newer.

```bash
node --version
```

```
v26.6.0
```

Then start it from the checkout:

```bash
npm start
```

`npm start` builds the packages and launches SyPi with the core extensions loaded.

## If node is older than 22.19.0

Install a newer Node and start again. The requirement is declared in `packages/coding-agent/package.json` as `"node": ">=22.19.0"`. An older runtime is the first thing to rule out, because the failure it produces varies by version.

## Check which build you are running

```bash
sypi --version
```

```
0.4.0
```

One line, the version, nothing else. If the command is not found, SyPi is not on your `PATH`; run it from the checkout with `npm start` instead.

## If the build fails

`npm start` runs the package build before it launches anything. A build error means no SyPi starts at all. Reinstall the dependencies from the lockfile and try again:

```bash
npm ci
npm start
```

## If a native module does not load

SyPi carries native dependencies and picks a declared fallback when one does not work here. It reports the choice in one line:

```
natives: passwords in the OS credential store unavailable - connections that need a stored password refuse, and say why
```

A missing native never stops the start. It removes one capability:

| Dependency    | What it powers                            | What you get instead                                                 |
| ------------- | ----------------------------------------- | -------------------------------------------------------------------- |
| `keyring`     | passwords in the OS credential store      | connections that need a stored password refuse, and say why          |
| `sqlite`      | on-disk stores                            | stores that need a database refuse to open                           |
| `sqlite-vec`  | vector search over saved notes            | notes are searched in memory and are not kept between sessions       |
| `onnxruntime` | on-device embeddings                      | note capture and recall are off until an embedder is available       |
| `mysql2`      | read-only database queries                | no fallback is needed — the driver carries no native code            |
| `ssh2`        | tunnelled database connections            | no fallback is needed — the client carries no native code            |
| `node-pty`    | terminal capture in the benchmark harness | the harness cannot run; nothing the shipped product does is affected |

Each dependency is tested by doing its job, not by importing it. The keyring test stores a throwaway secret, reads it back, and deletes it. A machine with no desktop login session and no secret service has no keyring to unlock, so that test reports a host limitation rather than a broken module.

## If state.json will not parse

SyPi keeps your active profile in `~/.sypi/state.json`. When that file is unreadable, SyPi holds the last profile it knew and names the repair:

```
profile: state.json malformed at ~/.sypi/state.json; keeping last active profile "focused", not resetting to default; recovery: repair ~/.sypi/state.json or replace it with {"activeProfile":"focused"}
```

The middle clause changes with the cause. A permissions problem asks you to restore read permission for the path. A directory where a file belongs asks you to replace it with a regular JSON file.

The file is small. This is a valid one:

```json
{ "activeProfile": "trusted" }
```

Delete the file to return to the default profile, `trusted`.

## If a profile file will not parse

A corrupt profile is masked at runtime, so nothing tells you until you look. Run the health check:

```
/doctor
```

Open the `Runtime` group and read `profile / state parse`. A healthy machine reports how many profiles parse cleanly. A broken one names the file:

```
profile "work" fails to parse/validate — next: repair or remove it
```

Profile files live in `~/.sypi/profiles/<name>.json`. Repair the named file, or delete it — SyPi writes the four shipped profiles again on the next start.

## Read the startup diagnostics inbox

When something needs review, the home screen carries an inbox under the facts line. It stays collapsed so a recoverable fault does not fill the transcript.

| Key                     | What it does                                   |
| ----------------------- | ---------------------------------------------- |
| `enter`                 | expand the inbox, then run the selected action |
| `up` `down`, or `k` `j` | move between entries                           |
| `esc`                   | collapse it again                              |

These are the entries SyPi raises at start:

| Summary                            | What it means                                                                                |
| ---------------------------------- | -------------------------------------------------------------------------------------------- |
| `model catalog needs attention`    | `models.json`, a provider, or a catalog refresh failed. This one is an error, not a warning. |
| `previous model unavailable`       | the model from your last session is gone, and SyPi fell back                                 |
| `credentials migrated`             | credentials moved into the current store                                                     |
| `tmux keyboard setup needs review` | tmux is not configured for modified keys                                                     |
| `file search fallback is active`   | `fd` is unavailable, so autocomplete uses its built-in fallback                              |
| `search fallback is active`        | ripgrep is unavailable, so search uses its built-in fallback                                 |
| `anthropic extra usage is active`  | a subscription sign-in is in use for metered requests                                        |
| `resource needs review`            | a skill, prompt template, theme, or extension failed to load. The detail names the file.     |

Each entry carries an action. `open settings` opens the Settings screen. `run doctor` puts `/doctor` in the composer.

## Get a log out of a broken session

```
/debug
```

```
✓ debug log written
~/.sypi/sypi-debug.log
```

The file holds the timestamp, the terminal size, every rendered line with its visible width, and the session messages as JSON lines. Send it with a bug report.

## If the start hangs on the network

SyPi refreshes the model catalog at start. Turn that off:

```bash
sypi --offline
```

`SYPI_OFFLINE=1` does the same thing for every run in that shell.

## Next

- [Check what is broken](run-the-health-check.md) — what `/doctor` checks, and how to read each finding.
- [The model will not answer](the-model-will-not-answer.md) — credentials, rate limits, and slow turns.
- [The terminal looks wrong](the-terminal-looks-wrong.md) — colours, images, and keys that do not register.
