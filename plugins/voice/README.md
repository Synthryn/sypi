# Voice (optional)

`@synthryn/sypi-voice` is separately installed; core neither imports nor bundles it. It does two things with speech, each
through a program **already on the machine** and never through the cloud:

- **Dictation** (the main feature): speak a message, get text to edit and send. `/dictate` records with `sox` or
  `ffmpeg` and transcribes with a local whisper model (whisper.cpp, faster-whisper, or your own command), or with
  macOS's on-device recognizer.
- **Read aloud**: `say` on macOS, `espeak-ng` / `spd-say` on Linux, or a local Piper voice model or your own command.

It never downloads a model, a voice or a program on its own (the one exception is the **Download model** button below, which only acts when you press it). When something is missing, every surface says what to install.

## Download model

With the local engine in use and `modelFolder` set, the `/voice` panel shows **Download model**. Pressing it fetches the one
model named by `downloadModel` (`tiny.en`, `tiny`, `base.en`, `base`, `small.en` or `small`) into `modelFolder`, with a
percentage while it runs. Nothing is downloaded until you press it. The file comes from a fixed commit of the
`ggerganov/whisper.cpp` repository on Hugging Face and must match its pinned size and SHA-256; it is written to a temporary
file and renamed into place only once it matches, and a partial or mismatching file is deleted. An existing model is never
overwritten.

## Dictation

`/dictate` starts recording. Recording ends when you run `/dictate` again (or press **Stop and transcribe** in the
`/voice` panel), or by itself after a pause in your speech (`dictationStop`) or `dictationMaxSeconds`. The text is
shown in the command's reply and in the `/voice` panel, where **Put in message** adds it to your unsent message
(through the client's standard insert button, so you edit it in the composer before sending) and **Copy text** copies
it. When a recording ended by itself, run `/dictate` once more to receive the text; it never starts a new recording
while a transcript is waiting. The audio lives in a private temporary folder and is deleted as soon as the text is
made; only the text is kept in memory.

There is no composer button or manifest key binding for plugins today. Bind the command in Settings -> Keys (the
action is `plugin.command.voice.dictate`) to put it on a key, and use the command palette or `/dictate` otherwise.
Core has no host effect that fills the composer on its own, so the transcript is handed over with the press of
**Put in message** rather than inserted silently.

**Over SSH** the plugin runs on the machine SyPi runs on, so it records that machine's microphone, not the one you
sit at. The panel says so when it can tell (the SSH variables, or an `sshd` among the plugin's ancestors).

### Engines

| `dictationEngine` | What it uses                                                                                                                                                                                          |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `local` (default) | A recorder (`rec`/`sox`, else `ffmpeg`; `dictationRecorder`) and a transcriber (`dictationTool`: `whisper-cpp` = `whisper-cli`/`whisper-cpp`, `faster-whisper` = `whisper-ctranslate2`, or `custom`). |
| `system`          | macOS on-device recognition through a helper built on your own Mac. See "macOS system recognition" below.                                                                                             |

**Models.** `dictationModel` is a model file (whisper.cpp `ggml-*.bin`) or a faster-whisper model name. Unset, the
first model found is used, preferring base, then small, then tiny. The panel lists every `ggml-*.bin` found in
`~/.cache/whisper`, `~/.cache/whisper.cpp`, `~/.local/share/whisper(.cpp)`, `~/whisper.cpp/models`, `~/models`,
Homebrew's and `/usr/local`'s `share/whisper-cpp`, `/usr/share/whisper.cpp/models`, plus `modelFolder`, with a
**Copy path** button for pasting into `dictationModel`. Nothing is fetched: download a model yourself from the
whisper.cpp project.

**Custom transcriber.** `dictationCommand` is a template such as
`/usr/local/bin/mytool --in {audio} --model {model} --lang {language}`. It is split into words first and filled
afterwards, so paths with spaces stay one argument and no shell is involved. `{audio}` is required; `{model}` and
`{language}` are optional (an unset one drops itself and the `-option` before it). The program prints the text on
stdout.

**Stopping.** `dictationStop` is `press` or `silence`. With `sox` silence is detected by sox itself
(`dictationSilence` seconds of quiet); with `ffmpeg` its `silencedetect` filter is watched, ending the recording at
the first pause after speech. `dictationMaxSeconds` always bounds a recording.

### macOS system recognition

**Not shippable as a ready binary and not verified working: `local` is the default everywhere.** Apple's on-device
recognizer (`SFSpeechRecognizer` with `requiresOnDeviceRecognition`) only runs inside a program that links the Speech
framework, carries an `NSSpeechRecognitionUsageDescription`, and is allowed under System Settings -> Privacy &
Security -> Speech Recognition. A plugin package holds no compiled code, so `dictationEngine: system` compiles a
short Swift helper (its source is in `src/system-stt.ts`) on your Mac with `swiftc` (Xcode or the Command Line
Tools) into the plugin's data folder the first time, then runs it on each recording. The helper built and linked here,
but under the headless agent session used for this work it aborted with SIGABRT before any permission prompt, and the
Mac was locked, so a transcription through it has not been observed. Treat `system` as experimental until you have
allowed Speech Recognition for your terminal and tried it; fall back to `local` when it fails.

## Read aloud

Markdown, the spoken text, processes and settings below apply to read-aloud. Piper and custom engines:
`engine: piper` needs `piper` on the path (or `command`), `speechModel` (a `.onnx` voice you downloaded) and a player
(`afplay`, `paplay`, `aplay` or sox `play`); the WAV is written to a private temporary folder, played, and deleted.
`engine: custom` runs `speechCommand` (a template with `{model}`, `{voice}`, `{rate}`; the text arrives on stdin).
`voice` is a Piper speaker number for multi-speaker voices. `auto` never picks Piper or custom.

## What it adds

| Surface                                       | What it does                                                                                                                                                                                                                                                                                                                                                     |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/dictate`                                    | Starts recording; run again (or `/dictate stop`) to end it and get the text; `/dictate cancel` drops it. See "Dictation".                                                                                                                                                                                                                                        |
| `/speak`                                      | Reads the last reply the plugin has seen aloud (see "Which reply" below).                                                                                                                                                                                                                                                                                        |
| `/speak <text>`                               | Reads that text.                                                                                                                                                                                                                                                                                                                                                 |
| `/speak stop` · `/hush`                       | Stops speaking at once and drops anything queued. `/hush` is a separate command so it can sit on a key or in the palette.                                                                                                                                                                                                                                        |
| `/voice`                                      | Panel: dictation status (recorder, engine, model, language, SSH note, models found, **Start dictating** / **Stop and transcribe**, the transcript with **Put in message**), then engine, voice and speed, the auto-speak switches, what was last spoken, the last reply seen, the engine's voices, **Stop**, **Read last reply** and **Test the voice** buttons. |
| `/voice replies\|approvals\|finished on\|off` | Switch one kind of auto-speak for this session (it survives a restart). The package setting decides until you switch.                                                                                                                                                                                                                                            |
| `/voice test`                                 | Speaks a short sample so you can judge voice and speed.                                                                                                                                                                                                                                                                                                          |
| `voice.speak` (model tool)                    | The model reads text aloud: when you ask it to, or as its spoken summary when voice replies are on. Per-tool consent applies like for every package tool.                                                                                                                                                                                                        |
| Request hooks                                 | Remember the replies they see (in memory, bounded). While voice replies are on they add one short instruction to each model request; otherwise they change nothing.                                                                                                                                                                                              |
| Observers                                     | `approval.waiting` and `run.settled`: say a short phrase when a tool call needs your approval, or when a run ends. Off until switched on.                                                                                                                                                                                                                        |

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

## Conversation

Off by default. Turn on **Voice conversation**, type `voice` in **Voice conversation sender**, approve the package's `channel` capability, then run `/voice talk`. The microphone stays open; when you pause (`talkPauseMs`) the speech is transcribed on this machine and sent to the session, and the reply is read aloud sentence by sentence. Speaking over a reply stops it and starts a new turn (use headphones; with speakers the bar for interrupting is raised, or turn **Barge-in** off). The panel's Conversation group shows listening, thinking or speaking, with Mute, Stop speaking and End buttons (also `/voice talk mute|unmute|hush|stop`). A cancelled run ends the conversation.

Engines are the ones above: a recorder (sox or ffmpeg), the dictation transcriber and the read-aloud engine, or a local OpenAI-compatible server (`talkSttUrl` for `/audio/transcriptions`, `talkTtsUrl` for `/audio/speech`). Those URLs must be http(s) on `localhost`, `127.x.x.x` or `[::1]`, without credentials; anything else is refused and redirects are never followed. A missing engine is named in the panel with what to install. Nothing leaves the device. The panel redraws on the last known occurrence, so a phase change may show on the next event or command.

## Configure

Settings → Plugins → Package settings → Voice settings (declared in the manifest, so the form validates each field); every field is optional and anything unknown or out of range is
refused rather than guessed:

| Setting                                          | Default                                                 | Meaning                                                                                                                                                                       |
| ------------------------------------------------ | ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `engine`                                         | `"auto"`                                                | `auto`, `say`, `espeak-ng`, `spd-say`, `piper` or `custom`.                                                                                                                   |
| `speechModel`, `speechCommand`                   | none                                                    | Piper voice model path; custom read-aloud command template.                                                                                                                   |
| `dictationEngine`                                | `"local"`                                               | `local` or `system` (macOS, experimental).                                                                                                                                    |
| `dictationRecorder`, `dictationTool`             | `"auto"`, `"auto"`                                      | `sox`/`ffmpeg`; `whisper-cpp`/`faster-whisper`/`custom`.                                                                                                                      |
| `downloadModel`, `dictationAutoSend`             | `base.en`, off                                          | The model the **Download model** button fetches; send a finished dictation to the session at once (needs `conversation` on and `voice` in `voiceSenders`).                    |
| `dictationModel`, `modelFolder`                  | first model found, none                                 | Speech model file or name; one more folder searched.                                                                                                                          |
| `dictationLanguage`, `dictationCommand`          | `"auto"`, none                                          | Language code; custom transcriber template (`{audio}` `{model}` `{language}`).                                                                                                |
| `dictationStop`, `dictationSilence`              | `"silence"`, 2                                          | `press` or `silence`; seconds of quiet.                                                                                                                                       |
| `dictationMaxSeconds`, `dictationDevice`         | 120, default microphone                                 | Longest recording; sox `AUDIODEV` name or ffmpeg input (`0`, `alsa:hw:1`).                                                                                                    |
| `command`                                        | none                                                    | Absolute path of the speech program; names the argument convention via `engine`.                                                                                              |
| `voice`                                          | engine default                                          | The engine's voice name (`say -v ?`, `espeak-ng --voices`).                                                                                                                   |
| `rate`                                           | 180                                                     | Words per minute (80-500); mapped to spd-say's relative scale.                                                                                                                |
| `autoReplies`, `replyInstruction`                | off, a short sentence                                   | Ask the model to end replies with `voice.speak`; the instruction text.                                                                                                        |
| `speakMode`                                      | `off`                                                   | `yield` reads the last message of a run when it ends, `assistant` reads every message as written; either replaces `autoReplies` and the finished phrase after a spoken reply. |
| `autoApprovals`, `approvalPhrase`                | off, "SyPi needs your approval."                        | Announce a waiting approval.                                                                                                                                                  |
| `autoFinished`, `finishedPhrase`, `failedPhrase` | off, "SyPi is done.", "SyPi stopped with an error."     | Announce the end of a run.                                                                                                                                                    |
| `maxChars`                                       | 2000                                                    | Longest text spoken in one go.                                                                                                                                                |
| `codeBlocks`, `codePhrase`                       | `summarize`, "Code block, {lines} lines of {language}." | `summarize`, `skip` or `read`; the spoken summary.                                                                                                                            |
| `linkPhrase`                                     | "link"                                                  | Spoken for a bare web address.                                                                                                                                                |
| `interrupt`                                      | `replace`                                               | `replace` or `queue`.                                                                                                                                                         |
| `panelVoices`                                    | 30                                                      | Voices listed in the panel (0 hides the list).                                                                                                                                |

## Build and pack

Build the core archive first with the repository's canonical `pnpm run build`, then in this directory
using a supported, prepared Node.js:

```sh
pnpm install --force && rm -f pnpm-lock.yaml
pnpm run build
pnpm run pack
```

It requests `presentation.publish`, `state.read` and `state.write`. Speech is started by the plugin's own
Node process (a full-host process, not an OS sandbox): install only deliberately trusted bytes.

## Limits

- Dictation was exercised with stand-in recorder and transcriber programs and real processes; no real microphone,
  sox, ffmpeg capture, whisper model or Piper voice was used (the Mac was locked and none is installed).
- Linux engines: `espeak-ng` and `spd-say` argument conventions follow their manuals; only `say` has been
  heard on a real machine. A different engine works through `command` plus `engine`.
- The panel and `/speak` act on the session the command was run in; the last-reply memory holds the 8
  most recent replies of the 16 most recent sessions, in memory only.
