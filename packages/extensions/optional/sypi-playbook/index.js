import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { extensionStateDir } from "@synthryn/sypi-coding-agent/extension-api";

const CONTEXT_MARKER = "--- playbook:";

const SEED_PLAYBOOKS = [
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
    body: "- Pin base image to explicit tag or digest, never latest.\n- Copy lockfiles and install dependencies before source.\n- Ship .dockerignore and never put secrets in image layers.\n- Run non-root USER.",
  },
  {
    id: "test-runner",
    title: "Reading test results honestly",
    trigger: {
      pathGlobs: ["**/*.test.*", "**/*.spec.*"],
      keywords: ["npm test", "npm run test", "vitest", "pytest", "jest", "go test", "cargo test"],
    },
    body: "- Confirm test count and process exit code.\n- A filtered, skipped, or timed-out run is not full proof.\n- Make a new test fail once before trusting it.",
  },
  {
    id: "package-manager",
    title: "Match project runtime and package manager",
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
    body: "- Use manager named by lockfile.\n- Respect pinned runtime.\n- Prefer npm ci or frozen lockfile in automation.\n- Do not add or upgrade dependencies without task need.",
  },
  {
    id: "db-migration",
    title: "Destructive schema and SQL changes",
    trigger: {
      pathGlobs: ["**/migrations/**", "**/migrate/**", "**/*.sql"],
      keywords: ["drop table", "truncate", "drop column", "alter table", "delete from"],
    },
    body: "- Test rollback and preserve backup before destructive SQL.\n- Wrap multi-statement changes in a transaction.\n- Use expand then contract for renamed columns.",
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
    body: "- Prefer --force-with-lease.\n- Preserve uncommitted work before destructive git commands.\n- Run git clean with --dry-run first.\n- Coordinate published history rewrites.",
  },
  {
    id: "secrets-env",
    title: "Handling secrets and .env files",
    trigger: {
      pathGlobs: ["**/.env", "**/.env.*", "**/*.pem", "**/*.key", "**/id_rsa*", "**/credentials*"],
      keywords: ["aws_secret", "api_key", "secret_key", "private_key", "-----begin", "password="],
    },
    body: "- Never commit secrets.\n- Never emit secret values in logs or transcript.\n- Rotate keys committed to history.\n- Load configuration from environment, not literals.",
  },
];

function config(ctx) {
  const raw = ctx.readScopedSettings("playbook");
  return { enabled: raw?.enabled === true };
}

function globToRegExp(glob) {
  let source = "";
  let index = 0;
  while (index < glob.length) {
    const char = glob[index] ?? "";
    if (char !== "*") {
      source += /[.+?^${}()|[\]\\]/u.test(char) ? `\\${char}` : char;
      index += 1;
    } else if (glob[index + 1] === "*") {
      if (glob[index + 2] === "/") {
        source += "(?:.*/)?";
        index += 3;
      } else {
        source += ".*";
        index += 2;
      }
    } else {
      source += "[^/]*";
      index += 1;
    }
  }
  return new RegExp(`^${source}$`, "i");
}

function validPlaybook(value) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const record = value;
  if (
    typeof record.id !== "string" ||
    typeof record.title !== "string" ||
    typeof record.body !== "string"
  )
    return false;
  if (
    typeof record.trigger !== "object" ||
    record.trigger === null ||
    Array.isArray(record.trigger)
  )
    return false;
  const trigger = record.trigger;
  return (
    (trigger.pathGlobs === undefined ||
      (Array.isArray(trigger.pathGlobs) &&
        trigger.pathGlobs.every((item) => typeof item === "string"))) &&
    (trigger.keywords === undefined ||
      (Array.isArray(trigger.keywords) &&
        trigger.keywords.every((item) => typeof item === "string")))
  );
}

function reason(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Read the user's playbooks. Every file that is dropped appends a reason to
 * `problems`: a hand-authored playbook that vanishes on a typo is
 * indistinguishable from one that was never picked up, so the caller has to
 * be able to say what it ignored.
 */
export function loadPlaybooks(problems = []) {
  const directory = extensionStateDir("playbooks");
  const user = [];
  try {
    for (const file of readdirSync(directory)) {
      if (!file.endsWith(".json")) continue;
      try {
        const parsed = JSON.parse(readFileSync(join(directory, file), "utf8"));
        if (validPlaybook(parsed)) user.push(parsed);
        else problems.push(`${file}: missing id, title, body, or trigger`);
      } catch (error) {
        problems.push(`${file}: ${reason(error)}`);
      }
    }
  } catch (error) {
    // No state directory yet is the ordinary first-run case, not a problem.
    if (error?.code !== "ENOENT") problems.push(`playbooks directory: ${reason(error)}`);
  }
  const overridden = new Set(user.map((playbook) => playbook.id));
  return [...SEED_PLAYBOOKS.filter((playbook) => !overridden.has(playbook.id)), ...user];
}

function strings(value, depth = 0) {
  if (depth > 4) return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap((item) => strings(item, depth + 1));
  if (typeof value === "object" && value !== null)
    return Object.values(value).flatMap((item) => strings(item, depth + 1));
  return [];
}

function paths(input) {
  if (typeof input !== "object" || input === null) return [];
  const record = input;
  const values = [];
  for (const key of ["path", "file_path", "filePath", "file", "paths", "files"]) {
    const value = record[key];
    if (typeof value === "string") values.push(value);
    else if (Array.isArray(value)) values.push(...value.filter((item) => typeof item === "string"));
  }
  return values;
}

export function matchPlaybooks(playbooks, input) {
  const inputPaths = paths(input);
  const haystack = strings(input).join("\n").toLowerCase();
  return playbooks.filter((playbook) => {
    const globs = playbook.trigger.pathGlobs ?? [];
    const words = playbook.trigger.keywords ?? [];
    return (
      globs.some((glob) => inputPaths.some((path) => globToRegExp(glob).test(path))) ||
      words.some((word) => haystack.includes(word.toLowerCase()))
    );
  });
}

export function registerPlaybook(api, options = {}) {
  const problems = [];
  const playbooks =
    options.loadPlaybooks === undefined ? loadPlaybooks(problems) : options.loadPlaybooks();
  const injected = new Set();
  if (problems.length > 0)
    api.on("session_start", (_event, ctx) => {
      ctx.ui.notify(`playbook: ignored ${problems.join(", ")}`, "warning");
      return undefined;
    });
  api.on("tool_result", async (event, ctx) => {
    if (!config(ctx).enabled || !Array.isArray(event.content)) return undefined;
    const matches = matchPlaybooks(playbooks, event.input ?? {}).filter(
      (playbook) => !injected.has(playbook.id),
    );
    if (matches.length === 0) return undefined;
    const additions = matches.map((playbook) => {
      injected.add(playbook.id);
      return {
        type: "text",
        text: `${CONTEXT_MARKER} ${playbook.title} ---\n${playbook.body.trim()}\n--- end playbook ---`,
      };
    });
    return { content: [...event.content, ...additions] };
  });
}

export default function playbookExtension(api) {
  registerPlaybook(api);
}
