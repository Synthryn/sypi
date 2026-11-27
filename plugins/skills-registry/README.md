# Skills registry (optional)

`@sypi/skills-registry` is separately installed; core neither imports nor bundles it. It finds,
installs, updates and removes skills (folders with a `SKILL.md`) from a git repository or a local
folder, and lets the model draft a new skill for you to review. It has no model calls, no static
or conditional prompt text and no default source.

## Commands

`/skills` opens the **Skills** panel: a search box, the open review sheets and one card per
installed skill. The box accepts search words or a git URL / folder to install from.

| Command                           | What it does                                                         |
| --------------------------------- | -------------------------------------------------------------------- |
| `/skills search <words>`          | Reads the configured sources and lists the skills that match         |
| `/skills install <source>`        | Reads a git URL or folder; a single skill opens its review at once   |
| `/skills install <source> <name>` | Opens the review for one skill of that source                        |
| `/skills installed`               | Lists the installed skills                                           |
| `/skills update [name]`           | Fetches each installed skill's source again; changed ones get a diff |
| `/skills remove <name>`           | Opens a review that deletes a skill this plugin installed            |

A source is `https://host/owner/repo.git`, `ssh://git@host/owner/repo.git`, `git@host:owner/repo.git`,
`file:///path/to/repo` or a folder path; add `#branch` to pick a branch or tag. A repository can
hold one skill at its root or many in sub-folders (up to three levels down).

## Consent

Nothing changes on disk until you press the confirm button of a review sheet. The sheet shows the
source and commit, every file with its size, the package **digest** (SHA-256 over all paths and
contents), a preview of `SKILL.md` and, for an update, a line diff of every changed file. An
update is refused if the installed copy was edited after the review, and a folder that was not
installed by this plugin is never replaced or removed. Packages with symbolic links, more than 64
files, files over 256 KiB, more than 1 MiB in total, unsafe paths, or a header the runtime would
reject (`name` must equal the folder name; lowercase, hyphenated) are skipped with the reason shown.

Git runs as a shallow clone into a throw-away folder with hooks, submodules and non-https/ssh/file
protocols disabled and prompts off; credentials come from your git credential helper or ssh keys
(no passwords in URLs). A skill's text becomes model instructions, so read the review.

## `skill.create`

The model may call `skill.create` with a `name`, `description`, `body` and optional resource
`files`. The draft appears as a review sheet; **Save skill** writes it, **Cancel** discards it. The
call waits for your choice (until the tool deadline) and tells the model `saved`, `discarded` or
`expired`. It never overwrites an existing skill.

## Configure

All settings are optional. In the profile editor choose **Plugins → Review package settings**:

```json
[
  {
    "origin": "local:sypi-skills-registry",
    "packageId": "skills-registry",
    "value": {
      "sources": ["git@git.example.org:team/skills.git", "~/shared-skills"],
      "skillsDirectory": ".agents/skills",
      "sshCommand": "ssh -i ~/.ssh/team_key -o IdentitiesOnly=yes -o BatchMode=yes"
    }
  }
]
```

- `sources`: where `/skills search` looks (at most 16).
- `skillsDirectory`: where skills are installed, absolute, `~/…` or relative to the workspace;
  default `.agents/skills`, the composer's `composer.skillRoots` default, so installed skills show
  in `$` completion and on the Skills page. Enable them per profile there.
- `sshCommand`: replaces `ssh -o BatchMode=yes` for git over ssh. The plugin does not inherit your
  environment, so an agent socket is not visible; name a key here if your key needs no passphrase.

## Build

```
pnpm install && pnpm run build && pnpm run pack
```

Tests: `TMPDIR=/private/tmp pnpm exec vitest run --config vitest.base.ts plugins/skills-registry/test/`
(needs `git`; the packaged-plugin test needs `pnpm run build && pnpm run pack` first).
