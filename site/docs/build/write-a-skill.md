# Write a skill

A skill is a directory holding a `SKILL.md` file: YAML frontmatter with a name and a description, and a body of instructions. Put your own skills in `~/.sypi/skills/`.

```bash
mkdir -p ~/.sypi/skills/release-notes
$EDITOR ~/.sypi/skills/release-notes/SKILL.md
```

A minimal skill:

```markdown
---
name: release-notes
description: Draft release notes from a range of commits
---

Read the commit range the user names with `git log --oneline <range>`.
Group the commits under Added, Changed, and Fixed.
Drop commits that only touch tests or formatting.
Write the result to CHANGELOG.md above the previous entry.
```

Run `/skills`. The skill is on the list, flagged `user, trusted`. Run `/reload` to put it in front of the agent for this session.

## Where a skill file goes

| Root    | Path                                     | Read when                        |
| ------- | ---------------------------------------- | -------------------------------- |
| User    | `~/.sypi/skills/<name>/SKILL.md`         | Always                           |
| Project | `<project>/.sypi/skills/<name>/SKILL.md` | Only while you trust the project |

The project root wins a name collision. Nothing outside those two roots is a skill root.

## The frontmatter fields

| Field                      | Type    | What it does                                                                             |
| -------------------------- | ------- | ---------------------------------------------------------------------------------------- |
| `name`                     | string  | The skill's identity, and the `/skill:<name>` command. Falls back to the directory name. |
| `description`              | string  | What the agent matches against. Required.                                                |
| `disable-model-invocation` | boolean | `true` hides the skill from the agent. You can still run it with `/skill:<name>`.        |

Everything below the closing `---` is the skill body.

## What the name must look like

A valid name is lowercase `a-z`, digits, and hyphens, at most 64 characters. It must not start or end with a hyphen, and must not contain two hyphens in a row.

SyPi loads a skill with an invalid name and warns:

```
name contains invalid characters (must be lowercase a-z, 0-9, hyphens only)
```

A skill with no `description`, or an empty one, is dropped and never loaded. A `description` longer than 1024 characters loads with a warning.

## Write the description for matching, not for people

SyPi puts every enabled skill's name, description, and file path into the system prompt, inside an `<available_skills>` block. The body stays out. The agent reads the file with the `read` tool when the description matches the task.

The description is therefore the whole routing signal. Name the task and its trigger words:

```yaml
description: Draft release notes from a range of commits. Use for changelogs, release summaries, and "what changed since" questions.
```

A description like `Helpful utilities` never matches anything.

## Reference other files from a skill

Put supporting files beside `SKILL.md` and refer to them by relative path:

```
~/.sypi/skills/release-notes/
  SKILL.md
  template.md
  scripts/collect.sh
```

SyPi tells the agent to resolve a relative path against the skill's own directory, and gives it the absolute path of `SKILL.md` to work from. Write `Read template.md in this directory` and the agent resolves it.

## Make a skill manual only

```yaml
---
name: incident-postmortem
description: Write a postmortem from an incident timeline
disable-model-invocation: true
---
```

The skill stays out of `<available_skills>`, so the agent never picks it on its own. `/skill:incident-postmortem` still expands it. `/skills` flags it `manual`.

Use this for a skill that costs a lot of tokens, or one that should run only when you ask.

## How `/skill:<name>` expands

SyPi strips the frontmatter and wraps the body:

```
<skill name="release-notes" location="~/.sypi/skills/release-notes/SKILL.md">
References are relative to ~/.sypi/skills/release-notes.

<the body>
</skill>
```

Text you type after the name is appended after the block, so `/skill:release-notes v0.3.0..v0.4.0` sends the instructions and the argument together.

## Ship a skill with a repository

Put it at `<project>/.sypi/skills/<name>/SKILL.md`. SyPi reads it only while you trust the project. In an untrusted clone it is never listed, never expanded, and never reaches the prompt.

A project skill overrides a user skill with the same name. That is a real capability handed to a repository, so read a project's skills before you trust it.

## Test a skill without installing it

```bash
sypi --skill ./my-skill
```

`--skill` takes a file or a directory and can be given more than once. It adds to the skills `/skills` already found. Pair it with `--no-skills` to load nothing else:

```bash
sypi --no-skills --skill ./my-skill
```

## Publish a skill

Put the skill directory in a Git repository and point people at it. SyPi's importer discovers a lone skill directory or a whole tree of them, so a repository can hold many:

```
skills/
  release-notes/SKILL.md
  incident-postmortem/SKILL.md
```

Someone installs it from the `/skills` board with `owner/repo`, or narrows to one directory with `owner/repo/tree/main/skills/release-notes`.

Keep each skill under the import caps: 200 files and 5 MB per skill. Use regular files. The importer skips symlinks.

## If the skill loads but the agent never uses it

Check that it is enabled in `/skills`, and that it does not set `disable-model-invocation`. Then rewrite the description to name the task in the words a person would use.

## If SyPi reports a name collision

Two skills resolved to the same name. Rename one directory, or set an explicit `name` in its frontmatter.

## Next

- [Add a skill](../extend/add-a-skill.md) — install, enable, and run skills
- [Write a subagent](write-a-subagent.md) — move a whole job to a background child session instead
- [Slash commands](../reference/slash-commands.md) — every command you can type, including `/skill:<name>`
