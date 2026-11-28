# Translations (optional)

`@sypi/i18n` is separately installed; core neither imports nor bundles it. It finds a project's locale
files, measures every locale against the source locale, and adds the keys a locale lacks, with your
approval of each file's diff.

## What it adds

| Surface                                        | What it does                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/i18n [filter]`                               | A panel: a progress bar per locale (completeness and missing count), a locale choice, a list choice (missing, extra, placeholders, unused, undefined), a text filter, and the rows as a table, paged. **Add missing keys** writes the shown locale; **Translate with the agent** puts the next command in your message; **Open** shows a locale file in the editor. |
| `/i18n sync <locale> [copy\|empty\|translate]` | Adds the locale's missing keys. `translate` hands the work to `i18n.sync` as a model-free run (you approve the tool, then each file's diff).                                                                                                                                                                                                                        |
| `i18n.check` (read-only)                       | A table: `kind` summary (each locale's completeness), `missing`, `extra`, `placeholders`, `unused` or `undefined`. `locale` names the locale for the first three; `filter` and `limit` narrow it.                                                                                                                                                                   |
| `i18n.sync`                                    | Proposes and, unless `apply` is false, writes the missing keys of one locale: copied from the source, empty, or translated by a child. `keys` picks keys and `limit` caps how many.                                                                                                                                                                                 |
| Status segment                                 | `i18n 82%` (the worst locale) or `i18n 14 missing`, toned by thresholds. Updated when a run ends and on `/i18n`.                                                                                                                                                                                                                                                    |

Results are cards: the lists as tables.

## What it reads

| Layout              | Files                                                                    | Keys                                                                          |
| ------------------- | ------------------------------------------------------------------------ | ----------------------------------------------------------------------------- |
| i18next             | `public/locales/<lng>/<namespace>.json`                                  | `namespace:key.path`; `t('key')` matches any namespace                        |
| next-intl, vue-i18n | `messages/<lng>.json`, `src/locales/<lng>.json` or `.yaml`               | `a.b.c`; `useTranslations('Ns')` + `t('c')` matches by suffix                 |
| Rails               | `config/locales/<lng>.yml`, `config/locales/<name>.<lng>.yml`            | the top-level locale key is dropped; `t('.title')` matches by suffix          |
| gettext             | `<lng>/LC_MESSAGES/*.po`, `<lng>.po`, a `.pot` template                  | the message id (with its context); with no source file the ids are the source |
| Java properties     | `messages_<lng>.properties` beside a bare `messages.properties` (source) | the property key                                                              |

A file is a locale file when its name or a folder below a `localeDirs` folder is a language code
(`en`, `pt_BR`, `zh-Hans`: a code must name a real language), or `extraFiles` lists it. YAML and JSON
nest keys with dots; list items are `key[0]`. Plural forms (`items_one`, `items_other`, `items.one`,
`items.other`) count as one key so a language with other forms is not flagged. YAML is read as maps,
scalars (plain, quoted, `|`, `>`) and scalar lists: other YAML is reported, never guessed.

## What it reports

- **Missing**: the source has it, the locale does not (or it is empty, `emptyIsMissing`; or a fuzzy
  gettext entry, `fuzzyIsMissing`). The bar is `done / source keys`.
- **Extra**: the locale has a key the source lacks.
- **Placeholders**: `{name}`, `{{name}}`, `{count, plural, ...}`, `%s`, `%1$s`, `%(name)s`, `%{name}`
  differ between source and translation.
- **Unused**: source keys no code asks for. **Undefined**: keys the code asks for that the source lacks.
  Code is scanned for calls of the `functions` (`t`, `$t`, `i18n.t`, `gettext`, `_`, ...) with a string
  first argument, `i18nKey="..."`, `t "key"` in Ruby templates, and your own `patterns` (group 1 is the
  key). ``t(`items.${kind}`)`` and `t('a.' + x)` mark every key under that stem used. A call finds a key by
  suffix (`t('title')` finds `home.title`), so unused is conservative. `ignoreKeys` (with `*`) keeps
  run-time keys out.

## Adding keys

`i18n.sync`, `/i18n sync` and the panel button plan the change and write each file through the host's
`workspace.write`: **the approval dock shows the diff and every write asks**. A write replaces only the
part of the file that changes, so a locale file of any size works; a change that would rewrite a file
too large for one write is split (run the sync again for the rest) or, when the file's layout differs from
2/4-space/tab JSON, reported. Keys land at the end of the part they belong to; a missing namespace file
is created next to its siblings; an empty translation is filled in place; nothing else is overwritten.

Modes: `copy` (the source text, optionally with `copyPrefix` so copies stand out), `empty`, and
`translate`: a child with the `translator` role (the manifest suggests it; the host binds it to your
profile's model) gets numbered strings and must answer JSON. A translation that is empty or changes a
placeholder is dropped and the key stays a copy. A panel button cannot start a child, so the panel's
button copies (or leaves empty, by `syncMode`) and the translate command is one click away.

Not supported: lists of maps in YAML, a new language with no file yet (create an empty file first), and
plural forms a language needs that the source lacks.

## Settings

Profile editor, Plugins, Review package settings; every field is optional.

| Setting                                                            | Default                                                        | Meaning                                                                  |
| ------------------------------------------------------------------ | -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `enabled`                                                          | `true`                                                         | Turn the plugin off without removing it.                                 |
| `sourceLocale`                                                     | `en`                                                           | The locale the others are measured against.                              |
| `localeDirs`, `extraFiles`                                         | `locales locale i18n lang ...`, none                           | Folder names, and extra paths (`*`, `**`), whose files are locale files. |
| `ignore`                                                           | `node_modules dist build vendor coverage ...`                  | Names (with `*`) never read.                                             |
| `codeExtensions`, `functions`, `patterns`, `ignoreKeys`            | see the manifest                                               | What code is scanned and for what.                                       |
| `pluralSuffixes`, `emptyIsMissing`, `fuzzyIsMissing`               | `true`                                                         | How plurals, empty and fuzzy translations count.                         |
| `checkPlaceholders`, `checkExtra`, `checkUnused`, `checkUndefined` | `true`                                                         | Which lists are computed and shown.                                      |
| `maxFiles`, `maxFileKiB`, `maxKeys`, `scanSeconds`                 | `8000`, `512`, `20000`, `10`                                   | Scan bounds and how long a scan is reused.                               |
| `syncMode`, `copyPrefix`, `syncKeys`                               | `copy`, empty, `200`                                           | What a sync puts in, a mark for copies, keys per sync.                   |
| `translateRole`, `translateBatch`                                  | `translator`, `40`                                             | The child role and keys per request.                                     |
| `view`, `rowsShown`, `localesShown`                                | `missing`, `12`, `24`                                          | The panel's list, rows per page, locales drawn.                          |
| `keyWidth`, `textWidth`, `barLabel`                                | `60`, `80`, `{name} ({code}) · {percent}% · {missing} missing` | Clipping and the bar's text.                                             |
| `syncLabel`, `translateLabel`, `rescanLabel`, `openLabel`          | button texts                                                   | Button labels.                                                           |
| `status`, `statusLabel`                                            | `percent`, `i18n`                                              | `percent`, `missing` or `off`, and its text.                             |
| `statusWarnBelow`, `statusDangerBelow`                             | `100`, `50`                                                    | The status turns warning / danger below these percentages (0 never).     |
| `toolRows`                                                         | `50`                                                           | Rows the tools return at most.                                           |

## Consent

`i18n.check` is read-only. `i18n.sync` asks as any tool does, and every file write asks again with its
diff (capability `workspace.write`). **Open** asks the client to show the file (`workspace.open`).
`translate` sends the source texts to the child role's model only.

## Build

`pnpm install --force && rm -f pnpm-lock.yaml && pnpm run build && pnpm run pack`. Tests:
`TMPDIR=/private/tmp pnpm exec vitest run --config vitest.base.ts --exclude ".cache/**" plugins/i18n/test`.
Qualify: `node scripts/qualify/run.mjs i18n`.
