# Add a skill

A skill is a Markdown file of instructions the agent reads when your task matches its description. Type `/skills` to see what you have, install one, or turn one off.

```
/skills
```

The skills board opens. It lists every skill SyPi found, then two action rows that are always there: **install a skill** and **search skills**. The legend reads:

```
up/down move · enter · u update · q/esc
```

`/skills` comes from `sypi-skills`, a core extension. It is already loaded. Do not install it.

## What a skill is

A skill is a directory holding a `SKILL.md` file with YAML frontmatter:

```markdown
---
name: release-notes
description: Draft release notes from a range of commits
---

Read the commit range the user names...
```

SyPi lists every enabled skill in the system prompt, inside an `<available_skills>` block that carries each skill's name, description, and file path. The agent reads the file with the `read` tool when the description matches the task. The body of the file never goes into the prompt until the agent reads it.

## Where SyPi looks for skills

SyPi reads two directories, and only two:

| Root    | Path                                     | Read when                        |
| ------- | ---------------------------------------- | -------------------------------- |
| User    | `~/.sypi/skills/<name>/SKILL.md`         | Always                           |
| Project | `<project>/.sypi/skills/<name>/SKILL.md` | Only while you trust the project |

The project root wins a name collision. In an untrusted clone the project root is never read, listed, or expanded. `/skills` says so:

```
project skills (.sypi/skills) hidden — project untrusted
```

Nothing else is a skill root. A `.claude/skills/` tree in your repository is not read as a skill.

## Install a skill

Move to **install a skill** and press `enter`. SyPi asks for a source:

```
install skill — github url or local path
owner/repo or ~/path/to/skill
```

Four source forms work:

- `owner/repo`
- `https://github.com/owner/repo`
- `git@github.com:owner/repo`
- `owner/repo/tree/<ref>/<subpath>` — one branch and one directory inside it

A local path also works, and a leading `~` expands.

SyPi shallow-clones the repository, finds every `SKILL.md` under it, and shows you exactly what it would write before writing anything:

```
warning: skills can be malicious — only install skills from sources you trust
review the skill files before enabling them

these skills will be written from an untrusted source:

  release-notes — Draft release notes from a range of commits
    into ~/.sypi/skills/release-notes

nothing in a skill runs on install — install these?
```

Confirm and SyPi copies the skill directories into `~/.sypi/skills/`.

## Search skills.sh for a skill

Move to **search skills** and press `enter`. Type a query. SyPi searches the public skills.sh registry first and shows each result's install count. Pick a skill to install its GitHub source. If skills.sh is unavailable or has no matching results, SyPi falls back to the public GitHub search API (using `gh` when it is on your `PATH`).

Skills can be malicious. Only install skills from sources you trust, review their files before enabling them, and do not treat an install count as a safety guarantee.

If neither route is reachable, SyPi reports `skills: search failed — <reason>` and changes nothing.

## Update a skill

Move to a skill row and press `u`. SyPi re-installs it from the source recorded at install time in `~/.sypi/skill-origins.json`, and overwrites the existing directory. If no origin is recorded, SyPi asks for the source again.

## Turn one skill on or off

Move to a skill row and press `enter` to flip it. The same change from the command line:

```
/skills enable release-notes
/skills disable release-notes
```

```
skills: release-notes disabled (profile trusted)
```

The toggle is written to the active profile's `skills` block, so a profile can carry its own set:

```json
{
  "skills": { "disabled": ["release-notes"] }
}
```

Use `enabled` instead for a whitelist. Only the names listed there stay on. A profile with no `skills` block leaves every skill on.

## Turn all skills off

```
/skills off
/skills on
```

`/skills off` writes `enableSkillCommands: false` to your global `settings.json`. The setting defaults to on. While it is off, no skill reaches the prompt and `/skill:<name>` refuses:

```
skills: globally off — run /skills on
```

## Run a skill by name

Type the skill's name as a command:

```
/skill:release-notes
/skill:release-notes v0.3.0..v0.4.0
```

SyPi replaces your message with the skill body wrapped in a `<skill>` block, then adds any text you typed after the name. The block names the skill's directory, so relative paths inside the skill resolve.

`/skill:<name>` works only for an enabled skill in one of the two SyPi roots. Anything else is refused:

```
skills: "foo" is not an enabled sypi skill — see /skills
```

## Read the skill list without a terminal interface

In a non-interactive context `/skills` prints text instead of opening the board:

```
skills: on (global — /skills on|off) · toggles: profile "trusted"
on  release-notes — Draft release notes from a range of commits [user, trusted]
off help-desk — Answer support tickets from the runbook [project, trusted, manual]
```

The flags are the source root, whether that root is trusted, and `manual` when the skill sets `disable-model-invocation`.

## Load a skill from a path for one run

```
sypi --skill ~/work/skills/release-notes
```

`--skill` takes a file or a directory and can be used more than once. It adds to what `/skills` already found.

```
sypi --no-skills
```

`--no-skills` (`-ns`) drops every discovered skill. A path you passed with `--skill` still loads.

## What a skill must never contain

The copy is untrusted content from someone else's repository. SyPi never executes it: `git` and `gh` run against the URL, never against file contents. The copy takes regular files only, skips symlinks, sanitises each name against path traversal, and stops at 200 files or 5 MB.

That protects your disk, not your session. The agent still reads the skill and acts on it. Read a skill before you enable it. Keep credentials and private data out of any skill you write.

## If a skill does not appear in the list

Check the frontmatter. SyPi drops a skill with no `description`. It keeps a skill with a bad `name` but warns. A valid name is lowercase `a-z`, digits, and single hyphens, at most 64 characters, with no leading or trailing hyphen. A missing `name` falls back to the directory name.

## If two skills share a name

The project root wins. The user-root skill is dropped from the list.

## Next

- [Write a skill](../build/write-a-skill.md) — the frontmatter fields and how to lay out a skill directory
- [Run work in subagents](run-work-in-subagents.md) — hand a whole piece of work to a background child session
- [Security](../about/security.md#project-trust-and-what-it-turns-on) — what a trusted repository is allowed to supply
