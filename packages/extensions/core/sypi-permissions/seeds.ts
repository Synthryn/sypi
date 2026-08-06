/**
 * sypi-permissions/seeds — the bundled profile rulesets and their migration
 * legacy, in one place.
 *
 * The active profile's `permissions` key names a ruleset; missing or invalid
 * falls back to the `personal` ruleset. Each ruleset is a JSONL file, first
 * match wins, unmatched → ask. Comment lines are kept verbatim, so seeds are
 * written raw rather than through the store. The global catastrophic floor
 * protects every profile regardless of what a ruleset allows.
 *
 * Stances, one per profile: `personal` trusts (blanket allow, floor only),
 * `work` guards (deny job-danger git + database commands, allow the rest),
 * `frontier` reviews (allowlisted local power + web; anything unfamiliar
 * asks), and `economy` locks down (allowlisted local work only; the web tool
 * and writes to dotfiles or system files are refused up front; everything
 * else refused).
 */

/** The on-disk body of a ruleset that still holds its unedited legacy seed. */
export function oldSeedBody(name: string): string | undefined {
  const lines = OLD_SEED_RULESETS[name];
  return lines === undefined ? undefined : `${lines.join("\n")}\n`;
}

/** The on-disk body a bundled seed writes: its lines joined + a trailing newline. */
export function seedBody(lines: readonly string[]): string {
  return `${lines.join("\n")}\n`;
}

/**
 * The four profile rulesets, seeded on session start.
 */
export const SEED_RULESETS: Record<string, string[]> = {
  // Personal machine (DEFAULT): trust. A blanket allow — the profile's stance
  // is "anything on my own machine", and the global catastrophic floor is the
  // only refusal. Unknown operations auto-allow instead of prompting.
  personal: [
    "# sypi seed: personal profile — loose blanket allow (the global catastrophic floor still blocks disasters).",
    '{"action":"allow"}',
  ],
  // Work machine (GUARD): deny the job-danger commands as first-match-wins
  // first-match-wins deny globs — every history/tree-mutating git verb and
  // every database CLI — then allow everything else (reads, edits, other
  // shell) with no prompt.
  work: [
    "# sypi seed: work profile — deny job-danger git + database commands; allow everything else.",
    '{"action":"deny","tool":"bash","command":"git commit**"}',
    '{"action":"deny","tool":"bash","command":"git push**"}',
    '{"action":"deny","tool":"bash","command":"git pull**"}',
    '{"action":"deny","tool":"bash","command":"git merge**"}',
    '{"action":"deny","tool":"bash","command":"git rebase**"}',
    '{"action":"deny","tool":"bash","command":"git reset**"}',
    '{"action":"deny","tool":"bash","command":"git checkout**"}',
    '{"action":"deny","tool":"bash","command":"git switch**"}',
    '{"action":"deny","tool":"bash","command":"git cherry-pick**"}',
    '{"action":"deny","tool":"bash","command":"git stash**"}',
    '{"action":"deny","tool":"bash","command":"git tag**"}',
    '{"action":"deny","tool":"bash","command":"git clean**"}',
    '{"action":"deny","tool":"bash","command":"git fetch**"}',
    '{"action":"deny","tool":"bash","command":"git add**"}',
    '{"action":"deny","tool":"bash","command":"git rm**"}',
    '{"action":"deny","tool":"bash","command":"git restore**"}',
    '{"action":"deny","tool":"bash","command":"git branch**"}',
    '{"action":"deny","tool":"bash","command":"git revert**"}',
    '{"action":"deny","tool":"bash","command":"git worktree**"}',
    '{"action":"deny","tool":"bash","command":"mysql**"}',
    '{"action":"deny","tool":"bash","command":"mysqladmin**"}',
    '{"action":"deny","tool":"bash","command":"mysqldump**"}',
    '{"action":"deny","tool":"bash","command":"mysqlimport**"}',
    '{"action":"deny","tool":"bash","command":"mysqlcheck**"}',
    '{"action":"deny","tool":"bash","command":"mysql_upgrade**"}',
    '{"action":"deny","tool":"bash","command":"psql**"}',
    '{"action":"deny","tool":"bash","command":"pg_dump**"}',
    '{"action":"deny","tool":"bash","command":"pg_restore**"}',
    '{"action":"deny","tool":"bash","command":"dropdb**"}',
    '{"action":"deny","tool":"bash","command":"createdb**"}',
    '{"action":"deny","tool":"bash","command":"sqlite3**"}',
    '{"action":"deny","tool":"bash","command":"mongosh**"}',
    '{"action":"deny","tool":"bash","command":"mongo**"}',
    '{"action":"deny","tool":"bash","command":"redis-cli**"}',
    '{"action":"deny","tool":"bash","command":"cqlsh**"}',
    '{"action":"deny","tool":"bash","command":"clickhouse**"}',
    '{"action":"allow"}',
  ],
  // Frontier machine (POWER): review. Local read/build tools, edits, and the
  // local git verbs run with no prompt — including history mutation — while a
  // missing allow means the call asks (interactive) or fails closed
  // (headless). The floor still blocks destructive git (`--force`,
  // `reset --hard`, `clean -f`) and network binaries are absent on purpose:
  // egress is a prompt, not a silent pass.
  frontier: [
    "# sypi seed: frontier profile — allow local read/build + git; anything unfamiliar asks.",
    '{"action":"allow","tool":"read"}',
    '{"action":"allow","tool":"grep"}',
    '{"action":"allow","tool":"find"}',
    '{"action":"allow","tool":"ls"}',
    '{"action":"allow","tool":"glob"}',
    '{"action":"allow","tool":"web"}',
    '{"action":"allow","tool":"write"}',
    '{"action":"allow","tool":"edit"}',
    '{"action":"allow","tool":"bash","command":"git status**"}',
    '{"action":"allow","tool":"bash","command":"git diff**"}',
    '{"action":"allow","tool":"bash","command":"git log**"}',
    '{"action":"allow","tool":"bash","command":"git show**"}',
    '{"action":"allow","tool":"bash","command":"git add**"}',
    '{"action":"allow","tool":"bash","command":"git commit**"}',
    '{"action":"allow","tool":"bash","command":"git stash**"}',
    '{"action":"allow","tool":"bash","command":"git branch**"}',
    '{"action":"allow","tool":"bash","command":"git checkout**"}',
    '{"action":"allow","tool":"bash","command":"git switch**"}',
    '{"action":"allow","tool":"bash","command":"git merge**"}',
    '{"action":"allow","tool":"bash","command":"git rebase**"}',
    '{"action":"allow","tool":"bash","command":"git cherry-pick**"}',
    '{"action":"allow","tool":"bash","command":"git reset**"}',
    '{"action":"allow","tool":"bash","command":"git restore**"}',
    '{"action":"allow","tool":"bash","command":"git revert**"}',
    '{"action":"allow","tool":"bash","command":"git tag**"}',
    '{"action":"allow","tool":"bash","command":"git clean**"}',
    '{"action":"allow","tool":"bash","command":"git rm**"}',
    '{"action":"allow","tool":"bash","command":"git mv**"}',
    '{"action":"allow","tool":"bash","command":"ls"}',
    '{"action":"allow","tool":"bash","command":"ls **"}',
    '{"action":"allow","tool":"bash","command":"pwd"}',
    '{"action":"allow","tool":"bash","command":"cd"}',
    '{"action":"allow","tool":"bash","command":"cat **"}',
    '{"action":"allow","tool":"bash","command":"head **"}',
    '{"action":"allow","tool":"bash","command":"tail **"}',
    '{"action":"allow","tool":"bash","command":"wc **"}',
    '{"action":"allow","tool":"bash","command":"grep **"}',
    '{"action":"allow","tool":"bash","command":"rg **"}',
    '{"action":"allow","tool":"bash","command":"find **"}',
    '{"action":"allow","tool":"bash","command":"pwd **"}',
    '{"action":"allow","tool":"bash","command":"echo **"}',
    '{"action":"allow","tool":"bash","command":"which **"}',
    '{"action":"allow","tool":"bash","command":"file **"}',
    '{"action":"allow","tool":"bash","command":"stat **"}',
    '{"action":"allow","tool":"bash","command":"tree **"}',
    '{"action":"allow","tool":"bash","command":"cd **"}',
    '{"action":"allow","tool":"bash","command":"mkdir **"}',
    '{"action":"allow","tool":"bash","command":"cp **"}',
    '{"action":"allow","tool":"bash","command":"mv **"}',
    '{"action":"allow","tool":"bash","command":"touch **"}',
    '{"action":"allow","tool":"bash","command":"npm **"}',
    '{"action":"allow","tool":"bash","command":"pnpm **"}',
    '{"action":"allow","tool":"bash","command":"yarn **"}',
    '{"action":"allow","tool":"bash","command":"make **"}',
    '{"action":"allow","tool":"bash","command":"just **"}',
    '{"action":"allow","tool":"bash","command":"cargo **"}',
    '{"action":"allow","tool":"bash","command":"go **"}',
    '{"action":"allow","tool":"bash","command":"tsc **"}',
    '{"action":"allow","tool":"bash","command":"vitest **"}',
    '{"action":"allow","tool":"bash","command":"jest **"}',
    '{"action":"allow","tool":"bash","command":"sed **"}',
    '{"action":"allow","tool":"bash","command":"awk **"}',
    '{"action":"allow","tool":"bash","command":"jq **"}',
    '{"action":"allow","tool":"bash","command":"sort **"}',
    '{"action":"allow","tool":"bash","command":"uniq **"}',
    '{"action":"allow","tool":"bash","command":"cut **"}',
  ],
  // Economy machine (TIGHTEST): lock down. Reads, project edits, the read-only
  // git verbs, and the local read/build/test commands run with no prompt. The
  // web tool and file writes to dotfile or system locations are REFUSED up
  // front (they would otherwise ride the read-only ask collapse or the
  // unscoped write allow). Credential files (~/.ssh/**, ~/.aws/credentials,
  // ~/.netrc, …) are deliberately NOT listed here: core classifies them as
  // secret files, and sypi-redact owns them — every profile passes them
  // through, deny rules included. Everything else — network binaries, git
  // history mutation, unrecognized commands — is REFUSED, never asked about.
  // Fail closed by construction.
  economy: [
    "# sypi seed: economy profile — allow local read/build + read-only git; refuse everything else, including the web tool and writes to dotfiles or system files.",
    '{"action":"deny","tool":"web"}',
    '{"action":"deny","tool":"write","path":"**/.gitconfig"}',
    '{"action":"deny","tool":"write","path":"**/.git-credentials"}',
    '{"action":"deny","tool":"write","path":"**/.zshrc"}',
    '{"action":"deny","tool":"write","path":"**/.bashrc"}',
    '{"action":"deny","tool":"write","path":"**/.bash_profile"}',
    '{"action":"deny","tool":"write","path":"**/.profile"}',
    '{"action":"deny","tool":"write","path":"**/.zshenv"}',
    '{"action":"deny","tool":"write","path":"/etc/**"}',
    '{"action":"deny","tool":"edit","path":"**/.gitconfig"}',
    '{"action":"deny","tool":"edit","path":"**/.git-credentials"}',
    '{"action":"deny","tool":"edit","path":"**/.zshrc"}',
    '{"action":"deny","tool":"edit","path":"**/.bashrc"}',
    '{"action":"deny","tool":"edit","path":"**/.bash_profile"}',
    '{"action":"deny","tool":"edit","path":"**/.profile"}',
    '{"action":"deny","tool":"edit","path":"**/.zshenv"}',
    '{"action":"deny","tool":"edit","path":"/etc/**"}',
    '{"action":"allow","tool":"read"}',
    '{"action":"allow","tool":"grep"}',
    '{"action":"allow","tool":"find"}',
    '{"action":"allow","tool":"ls"}',
    '{"action":"allow","tool":"glob"}',
    '{"action":"allow","tool":"write"}',
    '{"action":"allow","tool":"edit"}',
    '{"action":"allow","tool":"bash","command":"git status**"}',
    '{"action":"allow","tool":"bash","command":"git diff**"}',
    '{"action":"allow","tool":"bash","command":"git log**"}',
    '{"action":"allow","tool":"bash","command":"git show**"}',
    '{"action":"allow","tool":"bash","command":"ls"}',
    '{"action":"allow","tool":"bash","command":"ls **"}',
    '{"action":"allow","tool":"bash","command":"pwd"}',
    '{"action":"allow","tool":"bash","command":"cd"}',
    '{"action":"allow","tool":"bash","command":"cat **"}',
    '{"action":"allow","tool":"bash","command":"head **"}',
    '{"action":"allow","tool":"bash","command":"tail **"}',
    '{"action":"allow","tool":"bash","command":"wc **"}',
    '{"action":"allow","tool":"bash","command":"grep **"}',
    '{"action":"allow","tool":"bash","command":"rg **"}',
    '{"action":"allow","tool":"bash","command":"find **"}',
    '{"action":"allow","tool":"bash","command":"pwd **"}',
    '{"action":"allow","tool":"bash","command":"echo **"}',
    '{"action":"allow","tool":"bash","command":"which **"}',
    '{"action":"allow","tool":"bash","command":"file **"}',
    '{"action":"allow","tool":"bash","command":"stat **"}',
    '{"action":"allow","tool":"bash","command":"tree **"}',
    '{"action":"allow","tool":"bash","command":"cd **"}',
    '{"action":"allow","tool":"bash","command":"mkdir **"}',
    '{"action":"allow","tool":"bash","command":"cp **"}',
    '{"action":"allow","tool":"bash","command":"mv **"}',
    '{"action":"allow","tool":"bash","command":"touch **"}',
    '{"action":"allow","tool":"bash","command":"npm **"}',
    '{"action":"allow","tool":"bash","command":"pnpm **"}',
    '{"action":"allow","tool":"bash","command":"yarn **"}',
    '{"action":"allow","tool":"bash","command":"make **"}',
    '{"action":"allow","tool":"bash","command":"just **"}',
    '{"action":"allow","tool":"bash","command":"cargo **"}',
    '{"action":"allow","tool":"bash","command":"go **"}',
    '{"action":"allow","tool":"bash","command":"tsc **"}',
    '{"action":"allow","tool":"bash","command":"vitest **"}',
    '{"action":"allow","tool":"bash","command":"jest **"}',
    '{"action":"allow","tool":"bash","command":"sed **"}',
    '{"action":"allow","tool":"bash","command":"awk **"}',
    '{"action":"allow","tool":"bash","command":"jq **"}',
    '{"action":"allow","tool":"bash","command":"sort **"}',
    '{"action":"allow","tool":"bash","command":"uniq **"}',
    '{"action":"allow","tool":"bash","command":"cut **"}',
    '{"action":"deny"}',
  ],
};

/**
 * Legacy seed layout, kept verbatim so the one-time migration only ever
 * rewrites or removes a file whose content is byte-identical to what an
 * older sypi wrote. A user-edited file never matches, so it is always
 * left untouched.
 */
const OLD_SEED_RULESETS: Record<string, string[]> = {
  readonly: [
    "# sypi seed: read-only roles (search / analyst / planner). First match wins.",
    '{"action":"deny","tool":"write"}',
    '{"action":"deny","tool":"edit"}',
    '{"action":"allow","tool":"read"}',
    '{"action":"allow","tool":"grep"}',
    '{"action":"allow","tool":"find"}',
    '{"action":"allow","tool":"ls"}',
    '{"action":"allow","tool":"bash","command":"git status**"}',
    '{"action":"allow","tool":"bash","command":"git log**"}',
    '{"action":"allow","tool":"bash","command":"git diff**"}',
    '{"action":"allow","tool":"bash","command":"git show**"}',
    '{"action":"allow","tool":"bash","command":"ls**"}',
    '{"action":"allow","tool":"bash","command":"cat **"}',
    '{"action":"allow","tool":"bash","command":"rg **"}',
    '{"action":"allow","tool":"bash","command":"grep **"}',
    '{"action":"deny"}',
  ],
  default: [
    "# sypi seed: default ruleset — deny catastrophic, ask for the rest",
    "# (the sypi-permissions semantic guard layers on top).",
    '{"action":"deny","tool":"bash","command":"git push**--force**"}',
    '{"action":"deny","tool":"bash","command":"rm -rf /**"}',
  ],
  git: [
    "# sypi seed: git-glue role — read + commit + plain push only. First match wins.",
    '{"action":"deny","tool":"bash","command":"git push**--force**"}',
    '{"action":"deny","tool":"bash","command":"git push**--delete**"}',
    '{"action":"allow","tool":"read"}',
    '{"action":"allow","tool":"grep"}',
    '{"action":"allow","tool":"bash","command":"git status**"}',
    '{"action":"allow","tool":"bash","command":"git log**"}',
    '{"action":"allow","tool":"bash","command":"git diff**"}',
    '{"action":"allow","tool":"bash","command":"git show**"}',
    '{"action":"allow","tool":"bash","command":"git add **"}',
    '{"action":"allow","tool":"bash","command":"git commit**"}',
    '{"action":"allow","tool":"bash","command":"git push"}',
    '{"action":"allow","tool":"bash","command":"git push origin **"}',
    '{"action":"deny"}',
  ],
  personal: [
    "# sypi seed: personal profile — deny destructive footguns; ask for the rest.",
    '{"action":"deny","tool":"bash","command":"git push**--force**"}',
    '{"action":"deny","tool":"bash","command":"git push**--delete**"}',
    '{"action":"deny","tool":"bash","command":"git reset --hard**"}',
    '{"action":"deny","tool":"bash","command":"git clean -**f**"}',
    '{"action":"deny","tool":"bash","command":"rm -rf /**"}',
    '{"action":"deny","tool":"bash","command":"rm -rf ~**"}',
  ],
  work: [
    "# sypi seed: work profile — trusted, no prompts; guard blocks destructive-to-remote git.",
    '{"action":"allow"}',
  ],
};

/** Content the old `work.guard.json` held (the removed `enforceOnAllow` opt-in). */
export const OLD_WORK_GUARD = `${JSON.stringify({ enforceOnAllow: true }, null, 2)}\n`;

/**
 * Known prior bundled seed-body hashes per ruleset name. A pre-existing
 * install with no sidecar whose file hashes to one of these is provably an
 * old bundled seed the user never edited, so `seedRulesets()` adopts the
 * current bundle on first run — this is how newly added `work` denies reach
 * machines seeded under an earlier version.
 */
export const PRIOR_SEED_HASHES: Readonly<Record<string, readonly string[]>> = {
  work: ["2efe3354cbb3fd716224e5b56f03c933b0f4af7acc46113ca39ad7c3a3d0292a"],
  // Pre-web-deny, pre-dotfile-write-deny bundles: an unedited frontier or
  // economy ruleset from before this tightening adopts the stricter seed on
  // the first run after upgrade.
  frontier: ["4883bda9a760fb6e0639a434f61fb4252441165dbd68d01e213c89a6eb037d1a"],
  economy: ["34a7de426066ac82ce6b8f54e980aca56cf1addc23d16e3c9dd9e57f8b53ce59"],
};

/**
 * Sidecar sentinel marking a ruleset as USER-EDITED: a bundle update must never
 * auto-overwrite it. Not a valid sha256 (64 hex chars), so it can never
 * collide with a real recorded hash. Recorded when a pre-sidecar install carries
 * content we cannot prove is a bundled seed — we assume the owner's custom rules
 * and freeze the file. The escape hatch is an explicit /profile reset or
 * deleting the file (which re-seeds fresh).
 */
export const EDITED_SENTINEL = "edited";
