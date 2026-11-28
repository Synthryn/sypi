# Release notes (release-notes)

`/release-notes` drafts release notes from your git history: Conventional Commits and pull request references grouped into a markdown section, a version bump suggestion, and a preview of the change to `CHANGELOG.md` that you write with one button. The grouping works fully offline; a read-only writer model can polish the wording on top. Nothing is written until you choose **Write**, and the host asks you first.

## Use

`/release-notes` takes one optional argument:

| Command                       | Covers                                                                                                         |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `/release-notes`              | The commits since the newest release tag. When `HEAD` is itself that tag: that release since the one before it |
| `/release-notes v1.2.0`       | The commits since `v1.2.0`, up to `HEAD`                                                                       |
| `/release-notes v1.2.0..v1.3` | The commits between two refs (tags, branches, commits)                                                         |

With no tags at all the whole history is covered. The range can also be typed into the panel's range box.

A tag counts as a release when it matches `tagPattern` and holds an `x.y.z` version (`v1.2.3`, `app-1.2.3-rc.1`); tags are ordered by version, not by name or date.

## What is listed

Commits are read as Conventional Commits (`type(scope)!: description`). A trailing `(#12)` and `Closes #12` / `Fixes #12` lines become references. A merge commit a hosting service made for a pull request stands for the branch it merged, under the pull request's title and number; other merges are skipped because their commits are listed themselves.

Sections come in a fixed order: Breaking changes, Features, Bug fixes, Performance, Reverts, Refactoring, Documentation, Tests, Build, CI, Style, Chores, Other changes (commits that are not conventional). A breaking change (`!` or a `BREAKING CHANGE:` footer) is listed once, under Breaking changes, with the footer text under it. Which types are listed is the `include` setting; breaking changes always are.

## Version suggestion

From every commit in the range (not only the listed ones): a breaking change suggests a major bump, a feature a minor one, a fix, performance change or revert a patch, and anything else no release. The next version is counted from the range's starting tag. Before 1.0.0 a breaking change bumps the part named by `preOneBreaking` (`minor` by default). An untagged range is headed with the suggested version (or `Unreleased` with `heading: "unreleased"` or when there is nothing to count from); a tagged range is headed with that tag's version and the tag commit's date.

## The panel

The panel shows the range, commit counts and the version suggestion, the range box, the draft as markdown, and the change to the changelog as a diff. Buttons:

- **Write to CHANGELOG.md** replaces the section of the same version if there is one, otherwise adds the section above the newest release (below an `Unreleased` section), otherwise at the end; a missing file is created. It is a host file write: the approval dock shows the change and the file is written only once you allow it. It is refused when the file changed since the preview.
- **Polish with the writer** / **Use the offline draft** switch between the commit wording and the writer's.

## Polishing

When `polish` is on, the `notes-writer` child role (bound to your profile's model, no tools) is asked once for a one-line user-facing rewrite of each entry and optionally a highlights paragraph. Its reply is validated: only known entry ids, single lines of at most 240 characters; unusable rewrites are ignored and counted. Scopes, references, hashes and authors are added by the package, never by the model. A failed or malformed reply leaves the offline draft. At most about 30 KB of entries go in one request; the rest keep their commit wording.

## Package settings

| Setting          | Meaning                                                                  | Default                       |
| ---------------- | ------------------------------------------------------------------------ | ----------------------------- |
| `include`        | Commit types listed (`feat`, `fix`, `perf`, `docs`, ..., `other`)        | `feat`, `fix`, `perf`, `docs` |
| `showScopes`     | Start an entry with its `**scope:**`                                     | `true`                        |
| `showHashes`     | End an entry with the short commit hash                                  | `false`                       |
| `showAuthors`    | End an entry with the author                                             | `false`                       |
| `showDate`       | Put the date in the heading                                              | `true`                        |
| `repoUrl`        | Link `#12` references to `<repoUrl>/issues/12`; empty = plain references | empty                         |
| `tagPattern`     | Regular expression a release tag must match                              | `^v?\d+\.\d+\.\d+`            |
| `changelogPath`  | The changelog, relative to the workspace                                 | `CHANGELOG.md`                |
| `maxCommits`     | Most commits read (1-2000); the newest are kept                          | 500                           |
| `heading`        | `version` (untagged ranges get the suggested version) or `unreleased`    | `version`                     |
| `preOneBreaking` | Part a breaking change bumps before 1.0.0: `minor` or `major`            | `minor`                       |
| `polish`         | Ask the writer role for better wording                                   | `true`                        |
| `highlights`     | Also ask for a short highlights paragraph                                | `true`                        |
| `role`           | The child role id that polishes                                          | `notes-writer`                |
| `contextLines`   | Unchanged lines around the edit in the diff preview (0-20)               | 3                             |

## Authority and data access

The manifest requests `child.delegate` (the writer), `presentation.publish` and `workspace.write`. The package runs read-only `git` commands (`log`, `rev-list`, `rev-parse`, `for-each-ref`) in the workspace with an argument list, never a shell, with the repository's file-monitor program switched off and inherited `GIT_*` variables removed; a revision argument must look like a revision and name a commit. It reads the changelog file only when it is a plain file inside the workspace and writes it only through the host's approved `workspace.write`. The writer role sees commit subjects, scopes and breaking-change notes of the range, never file contents.

## Child role

Enabling the package in a profile that binds none of its roles binds `notes-writer` to the profile's model. To polish with another model, bind a child role for this package in `pluginConfiguration.local.hostChildWork.roles` (`contributionId` `release-notes`) and set `role` if you use another id.
