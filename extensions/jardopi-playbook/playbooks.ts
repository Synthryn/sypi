/**
 * jardopi-playbook/playbooks — the playbook type, its validation schema, the
 * shipped seed corpus, and the user-authored loader.
 *
 * A playbook is a small STATIC snippet of task-specific guidance plus a
 * deterministic trigger (path globs and/or keyword substrings). It is CONTENT,
 * not agent state — the seed corpus ships in-repo (it is documentation the model
 * reads at the right moment, not something the agent writes). Users author their
 * own playbooks as JSON files under `~/.pi/agent/jardopi/playbooks/` (L3): those
 * are merged over the seed set, a user id shadowing a seed of the same id.
 *
 * The seed set is deliberately drawn from DOCUMENTED agent failure modes rather
 * than guesses — the confident-green-lie (claiming tests pass without a real
 * run), wrong-runtime / package-manager mixing, destructive-schema clobbers,
 * git history-rewrite clobbers, and secret leakage. Each fires only when a tool
 * action actually touches its domain.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { stateDir } from "../../core/index.ts";

/** A deterministic, zero-embedding trigger. A playbook fires when ANY glob
 *  matches a path in the tool input OR ANY keyword is a substring of the input's
 *  text. A trigger with neither glob nor keyword never fires (fail-closed). */
export interface PlaybookTrigger {
  /** Glob patterns (`*`, `**`) matched against path-like fields in the input. */
  readonly pathGlobs?: readonly string[];
  /** Case-insensitive substrings matched against the input's string values. */
  readonly keywords?: readonly string[];
}

/** A single static, task-specific guidance snippet with its trigger. */
export interface Playbook {
  readonly id: string;
  readonly title: string;
  readonly trigger: PlaybookTrigger;
  readonly body: string;
}

const TRIGGER_SCHEMA = Type.Object({
  pathGlobs: Type.Optional(Type.Array(Type.String())),
  keywords: Type.Optional(Type.Array(Type.String())),
});

/** Schema for a user-authored playbook file (validated before it is trusted). */
export const PLAYBOOK_SCHEMA = Type.Object({
  id: Type.String(),
  title: Type.String(),
  trigger: TRIGGER_SCHEMA,
  body: Type.String(),
});

/**
 * The shipped seed corpus. Every body is terse, ASCII-only, and grounded in a
 * documented AI-agent failure mode so these are battle-tested gotchas, not
 * speculation. Keep bodies short — they are injected in-context, once each.
 */
export const SEED_PLAYBOOKS: readonly Playbook[] = [
  {
    id: "dockerfile",
    title: "Docker and container gotchas",
    trigger: {
      pathGlobs: [
        "**/Dockerfile",
        "**/Dockerfile.*",
        "**/*.dockerfile",
        "**/docker-compose*.y*ml",
        "**/compose.y*ml",
      ],
      keywords: ["docker build", "docker run"],
    },
    body: [
      "- Pin the base image to an explicit tag or digest, never `latest` — `latest` makes builds non-reproducible.",
      "- Order layers least- to most-frequently-changed: copy lockfiles and install deps BEFORE copying source, or every source edit busts the dependency cache.",
      "- Ship a `.dockerignore` (node_modules, .git, .env, build output) — without it the whole context balloons and secrets leak into layers.",
      "- Run as a non-root `USER`; root inside the container is a real privilege-escalation surface.",
      "- Each `RUN` is a cached layer: combine related steps and clean package caches in the SAME `RUN`, or the cruft persists in the image.",
      "- Secrets passed via `ARG`/`ENV` are baked into image history forever — use build secrets/mounts, not build args.",
    ].join("\n"),
  },
  {
    id: "test-runner",
    title: "Reading test results honestly (the confident green lie)",
    trigger: {
      pathGlobs: ["**/*.test.*", "**/*.spec.*"],
      keywords: [
        "npm test",
        "npm run test",
        "run check",
        "vitest",
        "pytest",
        "jest",
        "go test",
        "cargo test",
      ],
    },
    body: [
      "- Clean output or a fast exit is NOT proof of a pass — confirm how many tests actually RAN (a `0 passed` / `no tests found` run is green and worthless).",
      "- Trust the process EXIT CODE, not the absence of red text or a truncated tail.",
      "- A filter, `.only`, or a skipped suite can report success while covering nothing you changed.",
      "- A brand-new test that passes on its first run may assert nothing — make it fail once, then make it pass.",
      "- Never report success from a partial, filtered, or timed-out run; say what did and did not run.",
    ].join("\n"),
  },
  {
    id: "package-manager",
    title: "Match the project's runtime and package manager",
    trigger: {
      pathGlobs: [
        "**/package.json",
        "**/pnpm-lock.yaml",
        "**/yarn.lock",
        "**/package-lock.json",
        "**/requirements*.txt",
        "**/pyproject.toml",
      ],
      keywords: ["npm install", "npm i ", "yarn add", "pnpm add", "pip install"],
    },
    body: [
      "- Use the manager the LOCKFILE names: `package-lock.json`=npm, `yarn.lock`=yarn, `pnpm-lock.yaml`=pnpm. Mixing them corrupts the dependency tree.",
      "- Respect the pinned runtime (`.nvmrc`, `engines`, `.tool-versions`, `pyproject`); a wrong Node/Python version fails in confusing, unrelated ways.",
      "- In automation prefer `npm ci` / `--frozen-lockfile` so the lockfile is honored, not silently rewritten.",
      "- Do NOT add or upgrade dependencies unless the task asked — a changed lockfile is a real, reviewable diff, not a free side effect.",
    ].join("\n"),
  },
  {
    id: "db-migration",
    title: "Destructive schema and SQL changes",
    trigger: {
      pathGlobs: ["**/migrations/**", "**/migrate/**", "**/*.sql"],
      keywords: ["drop table", "truncate", "drop column", "alter table", "delete from"],
    },
    body: [
      "- Migrations are effectively forward-only in production: write and test a rollback, and never edit a migration that has already been applied.",
      "- `DROP` / `TRUNCATE` / `DROP COLUMN` / unqualified `DELETE` lose data irreversibly — confirm a backup exists before running one.",
      "- Wrap a multi-statement change in a transaction so a mid-way failure cannot leave a half-migrated schema.",
      "- A column rename is a drop+add to most ORMs: expand-then-contract (add new, backfill, switch, drop old) instead of renaming in place.",
    ].join("\n"),
  },
  {
    id: "git-history",
    title: "Git history rewrites and force operations",
    trigger: {
      keywords: [
        "git push --force",
        "push -f ",
        "git reset --hard",
        "git rebase",
        "git clean -f",
        "checkout -- ",
        "filter-branch",
        "filter-repo",
      ],
    },
    body: [
      "- `git push --force` clobbers teammates' commits — use `--force-with-lease` so a surprise upstream change aborts the push instead.",
      "- `git reset --hard` and `git checkout -- .` discard uncommitted work with no undo; stash or commit first.",
      "- `git clean -fd` permanently deletes untracked files and dirs (including new, unsaved work) — run it with `--dry-run` first.",
      "- Rebasing or `filter-branch`/`filter-repo` on a PUBLISHED branch rewrites shared history: coordinate, or don't.",
    ].join("\n"),
  },
  {
    id: "secrets-env",
    title: "Handling secrets and .env files",
    trigger: {
      pathGlobs: ["**/.env", "**/.env.*", "**/*.pem", "**/*.key", "**/id_rsa*", "**/credentials*"],
      keywords: ["aws_secret", "api_key", "secret_key", "private_key", "-----begin", "password="],
    },
    body: [
      "- Never commit secrets: confirm `.env`, key files, and credentials are in `.gitignore` BEFORE staging anything.",
      "- Do not echo secret VALUES into logs, tool output, or the transcript — reference them by name.",
      "- A key that was ever committed is compromised even after you remove it from HEAD; it must be ROTATED, not just deleted.",
      "- Load config from the environment, not from hardcoded literals in source.",
    ].join("\n"),
  },
];

/**
 * Load user-authored playbooks from `~/.pi/agent/jardopi/playbooks/*.json`
 * (L3 — never the repo). Each file is one playbook, validated against
 * {@link PLAYBOOK_SCHEMA}; a missing dir, an unreadable file, or an off-schema
 * file is skipped, never thrown. Fail-closed: a broken corpus yields no user
 * playbooks rather than a crash.
 */
export function loadUserPlaybooks(): Playbook[] {
  let files: string[];
  try {
    files = readdirSync(stateDir("playbooks")).filter((f) => f.endsWith(".json"));
  } catch {
    // No playbooks dir yet, or it is unreadable — nothing to add.
    return [];
  }
  const dir = stateDir("playbooks");
  const out: Playbook[] = [];
  for (const file of files) {
    try {
      const raw: unknown = JSON.parse(readFileSync(join(dir, file), "utf8"));
      if (Check(PLAYBOOK_SCHEMA, raw)) out.push(raw as Playbook);
    } catch {
      // Malformed JSON or a read error on one file — skip it, keep the rest.
    }
  }
  return out;
}

/**
 * The full corpus for a session: the seed set with any user playbook of the same
 * id removed (the user's authored version wins), followed by the user playbooks.
 */
export function loadAllPlaybooks(): Playbook[] {
  const user = loadUserPlaybooks();
  const overridden = new Set(user.map((p) => p.id));
  const seed = SEED_PLAYBOOKS.filter((p) => !overridden.has(p.id));
  return [...seed, ...user];
}
