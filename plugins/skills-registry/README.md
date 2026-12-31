# Skills

The plugin finds,
installs, updates and removes skills (folders with a `SKILL.md`) from a git repository or a local
folder, and lets the model draft a new skill for you to review. It has no model calls, no static
or conditional prompt text and no default source.

## Install

```sh
sypi --plugin install skills-registry
```

Or open `/plugins` in a session, choose **Skills**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Commands

`/skills` opens the **Skills** panel: a search box and one card per installed skill, or the open review
sheets, one at a time, the newest first. The box accepts search words or a git URL / folder to install from.

| Command                           | What it does                                                          |
| --------------------------------- | --------------------------------------------------------------------- |
| `/skills search <words>`          | Reads the configured sources and lists the skills that match          |
| `/skills market [words]`          | Browses the public skills index (popular, or search); see Marketplace |
| `/skills install <source>`        | Reads a git URL or folder; a single skill opens its review at once    |
| `/skills install <source> <name>` | Opens the review for one skill of that source                         |
| `/skills installed`               | Lists the installed skills                                            |
| `/skills update [name]`           | Fetches each installed skill's source again; changed ones get a diff  |
| `/skills remove <name>`           | Opens a review that deletes a skill this plugin installed             |

## Marketplace

`/skills market [words]` (or the **Market** and **Trending** tabs of the panel) browses the public skills
index that `npx skills` uses ([skills.sh](https://skills.sh); the CLI's `find` command calls
`GET /api/search?q=…`, see `src/market.ts` for the response formats). The search box searches as you
type (after a short pause, two letters or more); an empty box lists the most installed skills, **Trending** the
most installed in the last day. **Details** shows the publisher, install count, source, the link to its
skills.sh page and the start of its `SKILL.md` when the index can send it within the host's size limit.
**Review and install** clones the skill's GitHub repository (`https://github.com/<owner>/<repo>.git`, shallow,
no hooks) and opens the same review sheet as `/skills install`: every file, the digest and `SKILL.md`, and
nothing is written until you confirm. A source that is not a GitHub `owner/repo` is listed but not installable.
The index has no categories or tags, so there are none here.

The index is read through the host's network consent: run the palette action **Connect an HTTP API** for
`https://skills.sh/api/` once (no token; choose **Allow for session** on the first prompt to stop the asking
while you type), or list a consented `GET` destination under `destinations`. Without it the panel says
so and makes no request.

A source is `https://host/owner/repo.git`, `ssh://git@host/owner/repo.git`, `git@host:owner/repo.git`,
`file:///path/to/repo` or a folder path; add `#branch` to pick a branch or tag. A repository can
hold one skill at its root or many in sub-folders (up to three levels down).

## Consent

Nothing changes on disk until you press the confirm button of a review sheet. The sheet shows the
source and commit, every file with its size, the package **digest** (SHA-256 over all paths and
contents) and all of the text that would be written: `SKILL.md` first, then the other files, or for an
update a line diff of every changed file. The confirm button works once you have read to the end. A sheet
holds about 40 KB: other files that do not fit, or are not text, are named with a warning so you can open
them in the source. A `SKILL.md` over about 40 KB cannot be reviewed here, so its sheet has no confirm
button. A skill the model wrote has no source to open, so its sheet has none either when any file is not shown. An
update is refused if the installed copy was edited after the review, and a folder that was not
installed by this plugin is never replaced or removed. Packages with symbolic links, more than 64
files, files over 256 KiB, more than 1 MiB in total, unsafe paths, or a header the runtime would
reject (`name` must equal the folder name; lowercase, hyphenated) are skipped with the reason shown.

Git runs as a shallow clone into a throw-away folder with hooks, submodules and non-https/ssh/file
protocols disabled and prompts off; credentials come from your ssh agent or keys, and from your git credential helper only when the package
settings have `"gitCredentials": true` (your global git configuration is otherwise not read, so its
filters and aliases cannot run on a cloned repository). Put
no passwords in URLs. A skill's text becomes model instructions, so read the review.

## `skill.create`

The model may call `skill.create` with a `name`, `description`, `body` and optional resource
`files`. The draft appears as a review sheet; **Save skill** writes it, **Cancel** discards it. The
call waits for your choice (until the tool deadline) and tells the model `saved`, `discarded` or
`expired`. It never overwrites an existing skill.

## `skill.update` and `skill.delete`

The model may also call `skill.update` (same fields as `skill.create`) to change a skill this plugin
installed, and `skill.delete` (a `name`) to remove one. Both open the same review sheet as the commands:
an update shows the changed files as a diff and **Update** writes them; a delete lists the files that
would go and **Remove** deletes the folder. **Cancel** or no answer changes nothing, and the call tells
the model `saved`/`deleted`, `discarded` or `expired`. In an update, `files` lists every resource the skill
should keep (others are removed); leave it out to keep the existing resources. A skill that was added by hand,
not installed here, is never changed or deleted. An update that finds the folder edited after the proposal is refused.

## Installed skills in the prompt

Off by default. With `listSkills` on, each request gets one line, `Installed skills: a, b, c`: the names of
the skills in the skills folder (at most 50), nothing else.

## Configure

All settings are optional. In Settings, go to: Plugins tab > Package settings > Skills settings:

```json
[
  {
    "origin": "local:sypi-skills-registry",
    "packageId": "skills-registry",
    "value": {
      "sources": ["git@git.example.org:team/skills.git", "~/shared-skills"],
      "skillsDirectory": ".agents/skills",
      "sshCommand": "ssh -i ~/.ssh/team_key -o IdentitiesOnly=yes -o BatchMode=yes",
      "listSkills": false
    }
  }
]
```

- `sources`: where `/skills search` looks (at most 16).
- `skillsDirectory`: where skills are installed, absolute, `~/…` or relative to the workspace;
  default `.agents/skills`, the composer's `composer.skillRoots` default, so installed skills show
  in `$` completion and on the Skills page. Enable them per profile there.
- `destinations`: consented endpoints, written by the guided setup; `GET` must cover `marketUrl`.
- `marketUrl`: the index API root, default `https://skills.sh/api/` (a mirror or private index that serves
  the same routes works).
- `repositoryBase`: where marketplace skills are cloned from, default `https://github.com/` (https or file).
- `resultsShown`: marketplace results listed, 1–20, default 8.
- `listSkills`: add the installed skills' names to each request, default off.
- `sshCommand`: replaces `ssh -o BatchMode=yes` for git over ssh. The plugin does not inherit your
  environment, so an agent socket is not visible; name a key here if your key needs no passphrase.

## Tests

Tests run from the repository root with `pnpm test --files plugins/skills-registry/test/<file>.test.ts`; see CONTRIBUTING.md.
