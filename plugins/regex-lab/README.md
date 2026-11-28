# Regex lab (optional)

`@sypi/regex-lab` is separately installed; core neither imports nor bundles it. It is a workbench for
JavaScript regular expressions: build a pattern, test it against a sample text or a workspace file, see
what matched, read what each part of the pattern means, preview a replace as a diff and write it to the
file. The model can test and explain patterns too. It makes no model calls and adds no prompt text
beyond the tool descriptions.

## `/regex`

| You type                       | What happens                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `/regex`                       | The panel                                                                                              |
| `/regex <pattern>`             | The panel with that pattern (no slashes needed)                                                        |
| `/regex /pattern/flags <text>` | Pattern, flags and sample at once; `\n`, `\t` and `\\` in the sample are a new line, tab and backslash |
| `/regex file <path>`           | Uses a file inside the workspace as the sample                                                         |
| `/regex lib <name>`            | Loads a pattern from the library (a unique part of the name works)                                     |
| `/regex apply`                 | Writes the replace into the sample file (the host shows the diff and asks first)                       |

A pattern that is only the word `file`, `lib` or `apply` is typed in the panel's field or written as
`/file/`. A file's context menu has **Use as regex sample**, which puts `/regex file <path>` in the message.

## The panel

Fields: **Pattern**, **Flags**, **Sample text** and **a file in the workspace**; typing in the sample
clears the file, naming a file takes over from the sample. Each commit re-runs the pattern, and a file is
read again every time. Below them:

- a badge row: the match count, the time the run took, **ReDoS risk** and **g added** when the setting
  adds the `g` flag;
- the sample with every match between markers (`«` and `»`);
- a **table** of the matches: number, index, text and the capture groups (named ones by name);
- **What the pattern says**: every token with its meaning, indented by group;
- **Replace**: a field (`$1`, `$<name>`, `$&`, `$$`), a diff of the sample against the result, and
  **Apply replace to file** when the sample is a whole file the replace changes.

**Replace with nothing** removes the matches (an empty replace field means no preview). **Copy regex**
copies `/pattern/flags`. **Pattern library** loads a ready pattern (email, URL, IPv4, ISO date, UUID,
semantic version, a TODO comment and more) with its flags.

## Time guard and ReDoS warnings

Every run happens in a worker thread. The clock starts when the thread is up and a run that outlasts
`timeoutMs` is terminated: the panel shows **Timed out** and the model gets `timedOut`, never a hung
turn. Separately the pattern is read for shapes that backtrack badly: a group repeated without limit
that repeats something inside (`(a+)+`), repeated alternatives that match the same text (`(a|a)+`)
and the same open-ended repeat twice in a row (`\s*\s*`). A repeated group that starts with a character
none of its inner repeats can match (`(?:\.\w+)+`) is not flagged. It is a heuristic: it misses
some patterns and can warn about harmless ones.

## Tools

| Tool            | What it does                                                                                                          | Asks |
| --------------- | --------------------------------------------------------------------------------------------------------------------- | ---- |
| `regex.test`    | Matches of a pattern over `text` or a workspace file (`path`), with groups, the `replacement` result, risk and timing | no   |
| `regex.explain` | Tokens with meanings, capture groups, flags and risk, without running anything                                        | no   |

`regex.test` uses the flags exactly as given (without `g` only the first match is found) and changes
nothing on disk. A syntax error or a timeout is a result (`ok: false`), not a failed call.

## Applying a replace

Apply writes the whole replaced file through `workspace.write`: the host shows the change as a diff and
asks every time, and the write is refused if the file changed since it was read. One approved write
holds at most 24 KiB, so a larger file (or one the preview read only in part, see `sampleBytes`) cannot
be applied, and neither can a file that is not valid UTF-8.

## Settings

Package settings (`hostSettings`), all optional:

| Setting                                        | Meaning                                                                | Default                                |
| ---------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------- |
| `timeoutMs`                                    | Longest one run may take (20-10000)                                    | 1000                                   |
| `maxMatches`                                   | Most matches a run collects (1-200); also caps `regex.test`            | 100                                    |
| `tableRows`                                    | Rows of the matches table (1-60)                                       | 20                                     |
| `sampleBytes`                                  | Most bytes read from a file sample (1024-1048576)                      | 65536                                  |
| `previewChars`                                 | Characters of the highlighted sample (100-8000)                        | 1500                                   |
| `diffContext`, `diffChars`                     | Unchanged lines around a change (0-10); length of the preview          | 2, 8000                                |
| `defaultFlags`                                 | Flags a session starts with                                            | `g`                                    |
| `forceGlobal`                                  | List every match even without the `g` flag (panel only)                | true                                   |
| `showExplanation`, `showGroups`, `riskWarning` | Show the token table, the Groups column, the ReDoS warnings            | true                                   |
| `builtinLibrary`                               | Offer the built-in patterns                                            | true                                   |
| `library`                                      | Your own patterns: up to 32 of `{name, pattern, flags?, description?}` | none                                   |
| `markOpen`, `markClose`                        | Text around a match in the highlighted sample (up to 8 characters)     | `«`, `»`                               |
| `runLabel`, `applyLabel`, `copyLabel`          | Button labels                                                          | Run, Apply replace to file, Copy regex |

An unknown or out-of-range setting refuses the panel and the tools with a message naming it.

## Permissions

`presentation.publish` draws the panel; `workspace.write` writes a replace after you approve its diff.
Reading a sample file is limited to regular files inside the workspace. No network, no model calls.
