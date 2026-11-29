# Prose check (optional)

`@sypi/prose-lint` is separately installed; core neither imports nor bundles it. It is a writing
assistant for docs, READMEs, commit messages and code comments: it reads a file, a pasted passage or
the last assistant reply and reports what makes the writing hard to read, with a suggestion where one
is safe. The model can check its own docs too. It makes no model calls and adds no prompt text beyond
the tool description.

## `/prose` (alias `/lint-prose`)

| You type                | What happens                                                                  |
| ----------------------- | ----------------------------------------------------------------------------- |
| `/prose`, `/prose last` | Checks the newest assistant reply of this session                             |
| `/prose file <path>`    | Checks a file inside the workspace                                            |
| `/prose <path>`         | The same, when the one word is a workspace file                               |
| `/prose <text>`         | Checks that passage (a selection you paste); `/prose text <text>` is explicit |

A file's context menu has **Check prose**, which puts `/prose file <path>` in the message. The reply
is remembered from the moment the plugin runs (in memory only, 16 sessions); before that `/prose` asks
for a file or text.

## The panel

A badge row (`✖` errors, `▲` warnings, `●` notes, the word count), a table of findings (icon, line and
column, then rule, message and suggestion in one column that fits a phone), the rules in force, and two fields: **a file in the workspace** and
**pasted text**. For a file:

- **Apply a suggestion to the file** lists the findings that have one; picking one writes only that
  change. **Apply all suggestions** writes them all in one go.
- Both go through the host's approved `workspace.write`: the host shows the diff and asks, and the
  write is bound to the digest of the file that was read, so a file changed in between is refused.
- A file larger than `sampleBytes`, not valid UTF-8, or whose result is over 24 KiB is not offered.
  Text from the last reply or pasted has nothing to write to: it is only checked.

**Copy report** copies the findings as plain text.

## What is read

- Prose files (`.md`, `.txt`, anything unknown): fenced code, inline code, link targets, URLs, HTML
  tags, reference definitions and front matter are skipped.
- Code files (`.ts`, `.py`, `.go`, `.sh`, `.yaml` and more): only comments are read.
- A commit message (`COMMIT_EDITMSG`): `#` lines and `Co-authored-by:` style trailers are skipped.

## Rules

| Rule            | Severity | Finds                                                                       | Suggestion                       |
| --------------- | -------- | --------------------------------------------------------------------------- | -------------------------------- |
| `repeated-word` | error    | the same word twice in a row (`the the`; `had had` and `that that` pass)    | remove the second                |
| `spelling`      | error    | a word in neither the bundled wordlist nor your dictionary (off by default) | the nearest known word           |
| `weasel`        | warning  | vague words: very, really, basically, kind of, …                            | remove (not at a sentence start) |
| `long-sentence` | warning  | a sentence over `sentenceWords` words                                       | none                             |
| `terminology`   | warning  | a term your glossary tells you to avoid                                     | the preferred term               |
| `passive`       | note     | a be-verb with a participle (`was written`, `are reported`)                 | none                             |
| `wordy`         | note     | `in order to`, `due to the fact that`, `utilize`, …                         | the short form                   |

Spelling is the heavy check and off until you add it to `rules`. It ignores capitalized words (names),
identifiers (`camelCase`, `snake_case`, paths, `file.ext`), words in apostrophes, and common
inflections (`-s`, `-ed`, `-ing`, `-ly`, `-er`). The wordlist is small (common English plus the
vocabulary of technical writing); put project words in the dictionary file.

### Glossary and dictionary

The glossary is a workspace JSON file mapping the preferred term to what to avoid:

```json
{ "sign in": ["log in", "login"], "workspace": "work space" }
```

The dictionary is a text file of accepted words, one per line, `#` for comments. Both are read from
the workspace only, only when their rule is on; a missing or unusable file becomes a note in the
panel and the tool result, never a failure.

## Settings

| Setting                                  | Default                                               | Meaning                                     |
| ---------------------------------------- | ----------------------------------------------------- | ------------------------------------------- |
| `rules`                                  | all but `spelling`                                    | The rules that run                          |
| `sentenceWords`                          | `30` (8 to 200)                                       | Longest sentence before `long-sentence`     |
| `glossaryPath`                           | `.sypi/prose-glossary.json`                           | Glossary file; empty turns the glossary off |
| `dictionaryPath`                         | `.sypi/prose-dictionary.txt`                          | Dictionary file; empty turns it off         |
| `extraWeaselWords`                       | none                                                  | More words for the `weasel` rule            |
| `maxFindings` / `tableRows`              | `100` / `25`                                          | Findings kept; rows of the table            |
| `sampleBytes`                            | `65536`                                               | Most bytes read from a file                 |
| `runLabel`, `applyAllLabel`, `copyLabel` | `Check again`, `Apply all suggestions`, `Copy report` | Button texts                                |

## Tool

| Tool          | What it does                                                                                               | Asks |
| ------------- | ---------------------------------------------------------------------------------------------------------- | ---- |
| `prose_check` | Findings of `text` or a workspace file (`path`): rule, severity, line, column, message, fix and suggestion | no   |

`rules` narrows the run to some rules; a rule the settings switched off stays off and is named in
`advice`. `maxFindings` is capped by the setting. A missing input or an unreadable path is a result
(`ok: false`), not a failed call. Nothing is written.

## Build

```sh
pnpm --dir plugins/prose-lint run build   # typecheck, bundle dist/main.js, plugin-manifest.json
pnpm --dir plugins/prose-lint run pack    # sypi-prose-lint-0.1.0.tgz
```

## Limits

The rules read text; they do not parse grammar. Passive voice is a be-verb plus a participle, so a few
adjectives (`is closed`) are reported as notes; a sentence is split at `.`, `!` and `?` followed by
a capital, so unusual abbreviations can split one early. Spelling skips capitalized words, so a
mistyped sentence start is not caught.
