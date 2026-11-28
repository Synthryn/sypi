# Voice (optional)

`@sypi/voice` is separately installed; core neither imports nor bundles it. It reads text aloud with the
speech engine **already on the machine**: `say` on macOS, `espeak-ng` (or `espeak`) and `spd-say` on Linux.
It never downloads a model or a voice. When no engine is found, every surface says so and what to install.

## What it adds

| Surface                                       | What it does                                                                                                                                                                           |
| --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/speak`                                      | Reads the last reply the plugin has seen aloud (see "Which reply" below).                                                                                                              |
| `/speak <text>`                               | Reads that text.                                                                                                                                                                       |
| `/speak stop` · `/hush`                       | Stops speaking at once and drops anything queued. `/hush` is a separate command so it can sit on a key or in the palette.                                                              |
| `/voice`                                      | Panel: engine, voice and speed, the auto-speak switches, what was last spoken, the last reply seen, the engine's voices, **Stop**, **Read last reply** and **Test the voice** buttons. |
| `/voice replies\|approvals\|finished on\|off` | Switch one kind of auto-speak for this session (it survives a restart). The package setting decides until you switch.                                                                  |
| `/voice test`                                 | Speaks a short sample so you can judge voice and speed.                                                                                                                                |
| `voice.speak` (model tool)                    | The model reads text aloud: when you ask it to, or as its spoken summary when voice replies are on. Per-tool consent applies like for every package tool.                              |
| Request hooks                                 | Remember the replies they see (in memory, bounded). While voice replies are on they add one short instruction to each model request; otherwise they change nothing.                    |
| Observers                                     | `approval.waiting` and `run.settled`: say a short phrase when a tool call needs your approval, or when a run ends. Off until switched on.                                              |

### What is spoken

Markdown is stripped before the engine sees it: headings, bullets and table rows become sentences, links
keep their label, bare web addresses become a word (`linkPhrase`), emphasis and inline code lose their
marks, HTML comments and tags disappear. A fenced code block becomes a spoken summary
(`Code block, 12 lines of ts.`), is skipped, or is read out, per `codeBlocks`. Text longer than
`maxChars` is cut at a sentence end (or a word) and the card says it was cut.

### Which reply

The plugin is given each reply as the runtime commits it (its manifest declares `includeText` on the
`message.committed` hook, so the redacted, bounded text reaches only this package), so `/speak` reads the
newest reply, including one just finished. The request hooks also hand it the earlier history when the next
request starts. For a shorter spoken version either turn on **voice replies** (the model ends its answer by
calling `voice.speak` with a short spoken version, a few sentences, no code) or ask the model to read it
aloud. `/speak <text>` always works. Replies are cut at 8000 bytes before the plugin sees them.

Request hooks have no access to saved state, so a session switch made with `/voice replies on` reaches them
through the plugin's memory: after a restart of the plugin it is picked up again by the next `/voice`
command, speech tool call, approval or run end; until then the package setting decides.

### Processes

One speech process runs at a time. A new utterance cuts the current one off (`interrupt: "replace"`) or
waits (`"queue"`). Speech processes are children of the plugin process, never detached; shutdown, a closed
host pipe, SIGTERM and process exit all kill them, and a process that ignores the first signal is killed
after a second. The engine gets a small fixed environment (PATH, HOME, locale and the audio-session
variables such as `XDG_RUNTIME_DIR`), not the runtime's.

## Configure

Plugins → Package settings for `voice`; every field is optional and anything unknown or out of range is
refused rather than guessed:

| Setting                                          | Default                                                 | Meaning                                                                          |
| ------------------------------------------------ | ------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `engine`                                         | `"auto"`                                                | `auto`, `say`, `espeak-ng` or `spd-say`.                                         |
| `command`                                        | none                                                    | Absolute path of the speech program; names the argument convention via `engine`. |
| `voice`                                          | engine default                                          | The engine's voice name (`say -v ?`, `espeak-ng --voices`).                      |
| `rate`                                           | 180                                                     | Words per minute (80-500); mapped to spd-say's relative scale.                   |
| `autoReplies`, `replyInstruction`                | off, a short sentence                                   | Ask the model to end replies with `voice.speak`; the instruction text.           |
| `autoApprovals`, `approvalPhrase`                | off, "SyPi needs your approval."                        | Announce a waiting approval.                                                     |
| `autoFinished`, `finishedPhrase`, `failedPhrase` | off, "SyPi is done.", "SyPi stopped with an error."     | Announce the end of a run.                                                       |
| `maxChars`                                       | 2000                                                    | Longest text spoken in one go.                                                   |
| `codeBlocks`, `codePhrase`                       | `summarize`, "Code block, {lines} lines of {language}." | `summarize`, `skip` or `read`; the spoken summary.                               |
| `linkPhrase`                                     | "link"                                                  | Spoken for a bare web address.                                                   |
| `interrupt`                                      | `replace`                                               | `replace` or `queue`.                                                            |
| `panelVoices`                                    | 30                                                      | Voices listed in the panel (0 hides the list).                                   |

## Build and pack

Build the core archive first with the repository's canonical `pnpm run build`, then in this directory
using prepared Node 22.23.2:

```sh
pnpm install --force && rm -f pnpm-lock.yaml
pnpm run build
pnpm run pack
```

It requests `presentation.publish`, `state.read` and `state.write`. Speech is started by the plugin's own
Node process (a full-host process, not an OS sandbox): install only deliberately trusted bytes.

## Limits

- Linux engines: `espeak-ng` and `spd-say` argument conventions follow their manuals; only `say` has been
  heard on a real machine. A different engine works through `command` plus `engine`.
- The panel and `/speak` act on the session the command was run in; the last-reply memory holds the 8
  most recent replies of the 16 most recent sessions, in memory only.
