# Env files (optional)

`@sypi/env-files` is separately installed; core neither imports nor bundles it. It finds a project's `.env`
files and their templates, reports what is wrong with them, and brings a file up to its template, with your
approval of each file's diff. **A value is never shown or sent anywhere**: the panel and the tool name keys
and line numbers; the `reveal` setting may add a value's length, or its length and first and last character.

## What it adds

| Surface                 | What it does                                                                                                                                                                                                                                                    |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/env [filter]`         | A panel: badges (files, findings per kind), a table per file (key, finding, line), a choice between **Issues** and **All keys**, a text filter, **Add missing keys** per file (and for every file), **Open** per file, **Rescan**. `/env <text>` is the filter. |
| `/env sync [file]`      | Adds the keys a file's template has and the file lacks, as `KEY=` with an empty value, to one file or to every file. The host shows each file's diff and asks.                                                                                                  |
| `env.check` (read-only) | A table for the model: `kind` summary (a row per file with a count per kind), `issues`, or one kind (`missing`, `extra`, `empty`, `duplicate`, `malformed`, `secret`, `tracked`); `file` narrows by path, `limit` caps rows. Names, lines and counts only.      |

## What it reads

Files named `.env` or `.env.*` anywhere under the workspace (to `maxDepth`, skipping `ignore`d names such as
`node_modules`), git-ignored ones included, never through a link. A file whose name ends in a template suffix
(`templateSuffixes`: `example`, `sample`, `template`) is a template. An env file is compared with
`<its own name>.<suffix>` first (`.env.production` with `.env.production.example`), then with `.env.<suffix>`
in the same folder. Which files git tracks comes from `git ls-files`; without a repository nothing counts as
committed.

## What it reports

- **Missing**: the template has the key, the file does not. **Extra**: the file has a key the template lacks.
- **Empty**: a key with no value (not reported for templates, where that is the point).
- **Duplicate**: a key defined twice; the last one wins.
- **Malformed**: no `=`, a key that is not a name (`1ST`, `BAD KEY`), `KEY: value`, a quote that never closes,
  text after a closing quote. The reason is shown, never the line.
- **Secret**: in a file git tracks (the template included), a value that looks like a committed secret: a
  known token shape (AWS, GitHub, GitLab, Slack, Stripe, Google, npm, a private key, a web token), a password
  in a URL, or a key named like a secret (`secretWords`) whose value is `minSecretLength` characters or more
  and random-looking (`minEntropyTenths`). Stand-ins such as `changeme`, `your-key-here` or `${VAR}` are
  skipped. `secretsInUntracked` looks in files git does not track too.
- **Tracked**: git tracks an env file that is not a template and holds values, so they are in the history.

Quoted values may span lines; `export KEY=value`, comments, and `KEY = value` are understood.

## Adding keys

`/env sync` and the panel buttons plan the change and write each file through the host's `workspace.write`:
**the approval dock shows the diff and every write asks**. Only `KEY=` lines are appended (in the template's
order, with the file's own line endings); the template's values, secret or not, are never copied, and
nothing else in the file changes. A folder with a template and no env file shows the file it would create
(`targetName`, `.env` by default); `createMissingFile` turns creating off. The approval dock is the host's: its
diff shows a little of the file around the change, so it may show a neighbouring line.

## Settings

Every field is optional (profile editor, Plugins, Review package settings).

| Setting                                                                         | Default                           | Meaning                                                                                                     |
| ------------------------------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `enabled`                                                                       | `true`                            | Whether the panel and tool work at all.                                                                     |
| `ignore`                                                                        | `node_modules`, `.git`, `dist`... | Names (with `*`) of folders and files never entered.                                                        |
| `templateSuffixes`                                                              | `example`, `sample`, `template`   | Suffixes that make `.env.<suffix>` a template, in order of preference.                                      |
| `ignoreKeys`                                                                    | none                              | Keys (with `*`) no check reports, e.g. `NEXT_PUBLIC_*`.                                                     |
| `secretWords`                                                                   | `secret`, `token`, `password`...  | Words in a key name (split at `_`, `-`, `.`) that mark a secret.                                            |
| `checkMissing`, `checkExtra`, `checkEmpty`, `checkDuplicates`, `checkMalformed` | `true`                            | Turn one finding off.                                                                                       |
| `checkSecrets`, `checkTracked`                                                  | `true`                            | Secrets in tracked files; a tracked env file with values.                                                   |
| `secretsInUntracked`                                                            | `false`                           | Also look for secrets in files git does not track.                                                          |
| `minSecretLength`, `minEntropyTenths`                                           | `12`, `30`                        | What a secret-named key's value must be: this long, this many bits per character (tenths).                  |
| `reveal`                                                                        | `none`                            | `none` (`****`), `length` (`20 chars`) or `edges` (`Z…L (20 chars)`, long values only).                     |
| `edgeMinLength`                                                                 | `8`                               | Values shorter than this never show their edges.                                                            |
| `createMissingFile`, `targetName`                                               | `true`, `.env`                    | Create the env file from a lone template; its name.                                                         |
| `view`                                                                          | `issues`                          | The panel's list: `issues` or `all`.                                                                        |
| `filesShown`, `rowsShown`, `keyWidth`                                           | `20`, `15`, `48`                  | Panel limits.                                                                                               |
| `syncLabel`, `syncAllLabel`, `rescanLabel`, `openLabel`                         | English                           | Button texts.                                                                                               |
| `maxDepth`, `maxEntries`, `maxFiles`, `maxFileKiB`, `scanSeconds`               | `8`, `20000`, `200`, `256`, `10`  | Scan limits; a finished scan is reused for `scanSeconds` (Rescan and a changed setting scan again at once). |
| `toolRows`                                                                      | `50`                              | Rows `env.check` returns at most.                                                                           |

Nothing runs at idle: files are read when you open `/env`, press a button or the model calls `env.check`.

## Build

`pnpm install --force && rm -f pnpm-lock.yaml && pnpm run build && pnpm run pack`; the headless end-to-end
check is `node scripts/qualify/run.mjs env-files`.
