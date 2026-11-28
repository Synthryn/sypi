# Secrets scan (optional)

`@sypi/secrets-scan` is separately installed; core neither imports nor bundles it. It looks for leaked
credentials in your workspace (and, if you ask, in recent git history) and shows you **where** they are
and **what kind** they are. It never shows a secret: not to you, not to the model, not in part.

## What it adds

| Surface                       | What it does                                                                                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/secrets [filter]`           | Opens the panel: severity, `file:line`, commit and a masked value per finding. The filter matches severity, rule, path and commit.                              |
| `/secrets history`, `tree`    | Scan the working tree with the last commits' added lines, or the working tree only.                                                                             |
| Panel: Open in editor         | Opens the picked finding's file at its line.                                                                                                                    |
| Panel: Mark as false positive | Adds the finding to `.sypi/secrets-allow.json` with the reason you typed. The host shows the diff and asks before it writes.                                    |
| Tool `secrets.scan`           | Read-only. The model gets the same masked rows (severity, rule, file, line, commit, value). `source`, `file`, `severity`, `limit`.                              |
| Settle guard (opt-in)         | With `guardOnSettle`, before a turn ends the plugin scans the files git sees as changed and, once per finding, asks the model to remove a secret it just wrote. |

## What it scans

Files git would track, tracked or not, **never the ignored ones** (`git ls-files --cached --others
--exclude-standard`). Outside a git repository it walks the folder and skips the `ignore` names (git's
`.gitignore` is not read there). Lock files, source maps, SVGs and the allowlist itself are skipped
(`ignoreFiles`); so are binary files, files over `maxFileKiB`, and lines over `maxLineLength`.

History (`source: history`, or the panel's choice) reads the lines **added** by the last `historyCommits`
commits (merges excluded, at most `historyMaxMiB` of diff). A secret that is still in the tree shows once,
as a tree finding; one that was removed shows with the commit that added it.

### Rules

| Rule id                                                                                            | Finds                                                                                                                                                                      | Severity     |
| -------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `private-key`                                                                                      | a PEM private key (a header with a base64 body)                                                                                                                            | high         |
| `aws-access-key`, `aws-secret-key`                                                                 | AWS access key ids and secret access keys                                                                                                                                  | high         |
| `github-token`, `gitlab-token`                                                                     | personal and app tokens                                                                                                                                                    | high         |
| `slack-token`, `slack-webhook`                                                                     | Slack tokens and incoming webhooks                                                                                                                                         | high, medium |
| `stripe-live-key`, `stripe-test-key`                                                               | Stripe secret and restricted keys                                                                                                                                          | high, low    |
| `google-api-key`, `api-secret-key`, `npm-token`, `pypi-token`, `sendgrid-key`, `azure-storage-key` | provider keys                                                                                                                                                              | high         |
| `twilio-key`, `json-web-token`                                                                     | Twilio keys, signed tokens                                                                                                                                                 | medium       |
| `connection-string`                                                                                | the password in `postgres://user:pw@host` and kin                                                                                                                          | high         |
| `generic-secret`                                                                                   | a secret-named key (`secretWords`) whose value is at least `minSecretLength` long, mixes digits or symbols into its letters and has at least `minEntropyTenths` of entropy | medium       |

Stand-ins (`changeme`, `your-token`, `${VAR}`, `xxxx`) are never reported.

## Masking

A finding carries its rule, place, a masked value and a hash. The masked value is the rule's name and
`******`, plus the length with `showLength`. No character of the secret is ever shown, whatever the
settings: not in the panel, the tool result, the guard's instruction or the allowlist. The hash
(`fingerprint`) is a truncated SHA-256 of the rule and the secret and identifies the secret wherever it appears.

## The allowlist

`.sypi/secrets-allow.json`, safe to commit:

```json
{
  "version": 1,
  "allow": [
    {
      "fingerprint": "0123456789abcdef",
      "rule": "github-token",
      "path": "tests/fixtures/token.txt",
      "reason": "a documented test token"
    }
  ]
}
```

An entry silences that secret everywhere. A file that is not valid in this shape silences nothing and is
reported in the panel; the panel will not overwrite it. Allowing the first finding creates `.sypi/` when
it is missing; the approval says so ("creates folder .sypi/").

## Settings

Plugins → Package settings: `enabled`, `ignore`, `ignoreFiles`, `disabledRules`, `secretWords`,
`minSeverity` (`low`/`medium`/`high`), `entropyChecks`, `minSecretLength`, `minEntropyTenths` (35 is 3.5
bits), `maxFiles`, `maxFileKiB`, `maxLineLength`, `source` (`tree`/`history`), `historyCommits`,
`historyMaxMiB`, `scanSeconds`, `showLength`, `defaultReason`, `guardOnSettle`, `guardMaxFindings`,
`rowsShown`, `pathWidth`, `allowLabel`, `openLabel`, `rescanLabel`, `toolRows`.

## Settle guard

Off by default (`guardOnSettle`). When on, a turn that is about to end triggers a scan of the files
`git status` lists as changed or new. A secret not yet warned about in this session makes the agent keep
working with one instruction: the masked places, a request to move each out of the code (environment or a
secret store) and to tell you to rotate a real one. Each finding is warned once per session, so a false
positive cannot hold a turn open. Outside git it does nothing. For a commit-time check, run `secrets.scan`
(or `/secrets`) before committing; a git hook is yours to write.

## Permissions

Reads the workspace; writes only `.sypi/secrets-allow.json`, after you approve the diff. No network.
