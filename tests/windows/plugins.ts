// Which plugins can run on native Windows, judged by reading their code. A manifest gains
// `win32-x64` only after the plugin's tests pass on the hosted Windows machine.

/** Their tests run in .github/workflows/windows.yml. */
export const SHOULD_WORK = [
  "advisor",
  "api-mock",
  "checkpoints",
  "code-tour",
  "codemode",
  "confluence",
  "cost-guard",
  "discord",
  "docs-gen",
  "docs-preview",
  "export",
  "git",
  "git-graph",
  "gitlab",
  "goal",
  "heartbeat",
  "http-client",
  "init",
  "jira",
  "linear",
  "memory",
  "merge-conflicts",
  "notebook",
  "notion",
  "openapi",
  "otel",
  "panes",
  "plan",
  "prompt-suggest",
  "reader-formats",
  "reducer",
  "research",
  "review",
  "scheduler",
  "search-fetch",
  "secrets",
  "security-scan",
  "slack",
  "stream-rules",
  "usage-insights",
  "vault",
];

/** Expected to work, but not offered there yet: the code that would run was not judged. */
export const NOT_DECLARED: Readonly<Record<string, string>> = {
  panes: "its terminals are drawn by the terminal app, which has no Windows build or test yet",
};

const NAME_ONLY = "looks programs up on PATH without `.exe` or PATHEXT, so finds none";
const PATH_COLON = "splits PATH on `:`, which cuts every Windows drive letter off";

export const WILL_NOT_WORK: Readonly<Record<string, string>> = {
  "auto-format": NAME_ONLY,
  autoresearch: PATH_COLON,
  browser: NAME_ONLY,
  cloud: NAME_ONLY,
  "code-intelligence": NAME_ONLY,
  computer: "drives macOS through screencapture and osascript",
  containers: NAME_ONLY,
  coverage: NAME_ONLY,
  debugger: NAME_ONLY,
  "eval-kernel": `${NAME_ONLY}; the Python driver's shell is /bin/sh`,
  "keep-awake": "has a macOS and a Linux program only",
  "logs-search": NAME_ONLY,
  loop: PATH_COLON,
  "port-manager": `reads ports with lsof, ss or Linux netstat; ${NAME_ONLY}`,
  screenshot: "has macOS and Linux capture programs only",
  "task-runner":
    "runs npm, pnpm and yarn, which are `.cmd` files Node does not start without a shell",
  terraform: NAME_ONLY,
  "test-runner": NAME_ONLY,
  voice: "has macOS and Linux audio programs only",
  "web-preview": NAME_ONLY,
};

export const UNKNOWN: Readonly<Record<string, string>> = {
  "custom-tools": "runs commands the user wrote; scripts and `.cmd` files will not start",
  database: "needs psql or mysql as `.exe` on PATH",
  "db-migrations": "project tools are often `.cmd` files",
  "dep-updates": "package managers are often `.cmd` files",
  "docs-lookup": "splits GOPATH on `:`, so a set GOPATH is read wrongly",
  github: "`gh` must be found from a POSIX default PATH plus the inherited one",
  kubernetes: "needs kubectl as `.exe` on PATH",
  notifications: "desktop delivery has no Windows test",
  "shell-hooks": "a timed-out hook stops only its first process; hooks are usually shell scripts",
  "skills-registry": "clones with Git into folders whose links and file modes are untested",
  spelling: "needs aspell or hunspell",
  "ssh-hosts": "depends on the Windows OpenSSH client's behaviour",
  subagents: "an ACP command that is a `.cmd` file will not start",
};
