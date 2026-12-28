import {
  boolSetting,
  choiceSetting,
  sensitive,
  textSetting,
  type ReadSetting,
  commaList,
} from "../registry.ts";

const knob = { scopes: ["global"], hot: false } as const;
const RESTART = " Read when the runtime starts.";
const ENTRY = "[^,\\u0000-\\u001f]*[^,\\s\\u0000-\\u001f][^,\\u0000-\\u001f]*";
const LIST = new RegExp(`^${ENTRY}(?:,${ENTRY})*$`, "u");
const EXPECT = "a comma-separated list of commands, each one program name and its first arguments";

export const commandDeny = sensitive(
  textSetting({
    id: "grants.commandDeny",
    default: "",
    empty: true,
    pattern: LIST,
    expect: EXPECT,
    description: `Commands the agent is always refused, even where a permission or Approve all would allow them. Each entry is the start of a command: a program and its first arguments, such as "git push" or "rm -rf"; there are no wildcards or regular expressions. A bare program name matches it from any folder. A script run with sh, bash or zsh -c is checked piece by piece. Add " => reason" after an entry, such as "git push => open a pull request instead", and the agent is shown that reason when the entry refuses a command; a reason cannot contain a comma.${RESTART}`,
    ui: { tab: "Permissions", group: "Command rules", label: "Commands always refused" },
    ...knob,
  }),
);
const commandAsk = sensitive(
  textSetting({
    id: "grants.commandAsk",
    default: "",
    empty: true,
    pattern: LIST,
    expect: EXPECT,
    description: `Commands that always go to a person, even where a remembered permission or Approve all would allow them (a critical command, shown as such). Each entry is the start of a command: a program and its first arguments, such as "git push" or "kubectl apply"; there are no wildcards or regular expressions. A bare program name matches it from any folder. A script run with sh, bash or zsh -c is checked piece by piece. A command that also matches Commands always refused is refused.${RESTART}`,
    ui: { tab: "Permissions", group: "Command rules", label: "Commands always asked" },
    ...knob,
  }),
);
const gitGuard = sensitive(
  boolSetting({
    id: "runtime.gitGuard",
    default: false,
    description: `Refuse git stash, reset --hard, clean, restore and checkout over uncommitted changes in a main checkout; a linked worktree is not guarded. Commands on the allow list below pass; commands on the deny list are refused in a main checkout even when it is clean.${RESTART}`,
    ui: { tab: "Runtime", group: "Git guard", label: "Git guard" },
    ...knob,
  }),
);
const gitGuardAllow = sensitive(
  textSetting({
    id: "runtime.gitGuardAllow",
    default: "",
    empty: true,
    pattern: LIST,
    expect: "a comma-separated list of git commands without the word git",
    description: `Git commands the guard lets through, written without "git" (such as "stash list" or "checkout -b").${RESTART}`,
    ui: { tab: "Runtime", group: "Git guard", label: "Git commands allowed" },
    ...knob,
  }),
);
const gitGuardDeny = sensitive(
  textSetting({
    id: "runtime.gitGuardDeny",
    default: "",
    empty: true,
    pattern: LIST,
    expect: "a comma-separated list of git commands without the word git",
    description: `Git commands the guard always refuses in a main checkout, written without "git" (such as "rebase" or "branch -D"). The deny list wins over the allow list.${RESTART}`,
    ui: { tab: "Runtime", group: "Git guard", label: "Git commands refused" },
    ...knob,
  }),
);
const commandSplitAnd = sensitive(
  boolSetting({
    id: "runtime.commandSplitAnd",
    default: false,
    description: `Check "sh -c 'a && b'" (also bash and zsh) piece by piece: it runs without asking when a remembered permission covers every piece. Any piece without one, and any script with ;, |, a redirection, $( ), a backtick, a variable or a wildcard, asks as one command.${RESTART}`,
    ui: { tab: "Runtime", group: "Commands", label: "Check chained commands piece by piece" },
    ...knob,
  }),
);
const commandNonInteractive = sensitive(
  boolSetting({
    id: "runtime.commandNonInteractive",
    default: true,
    description: `Start the agent's commands with no pager, no editor, no git or ssh password prompt, no colour and TERM=dumb, so none can wait for input that never comes. Variables you pass (runtime.commandEnvPass) win. The command tool's nonInteractive field overrides this per call.${RESTART}`,
    ui: { tab: "Runtime", group: "Commands", label: "No-prompt command environment" },
    ...knob,
  }),
);
const commandDirenv = sensitive(
  boolSetting({
    id: "runtime.commandDirenv",
    default: false,
    description: `Load the .envrc nearest a command's directory through direnv (installed, and approved with "direnv allow") before the agent's command runs there. You are asked once per .envrc; a blocked file is reported and not loaded. Values of credential-named variables are masked in everything shown or stored.${RESTART}`,
    ui: { tab: "Runtime", group: "Commands", label: "Load .envrc with direnv" },
    ...knob,
  }),
);

export const sandboxMode = sensitive(
  choiceSetting({
    id: "runtime.sandbox",
    default: "off",
    options: ["off", "workspace", "readonly", "auto"] as const,
    description: `Run commands in an operating-system sandbox; it uses sandbox-exec on macOS and bubblewrap (bwrap) on Linux. "workspace" lets commands read broadly but write only in the workspace (the copy, for an isolated subagent), temp folders and cache folders (~/.cache, ~/.npm, ~/Library/Caches); when the tool is missing, commands are refused rather than run unsandboxed. "readonly" lets commands read broadly but write only in temp and cache folders: not in the workspace and not in git directories (so git cannot commit); a missing tool refuses commands too. The sandbox is tried once when the runtime starts; a tool that is installed but cannot work counts as missing. "auto" is "workspace" where the sandbox works and runs commands unsandboxed, with a notice, where it does not (or on another platform); with runtime.sandboxNetwork "block" it refuses them instead. A sandboxed command cannot read SyPi's own folder and state (scratch files, skills and installed plugins stay readable) or runtime.sandboxHiddenFolders. With "workspace", git can commit, but .git/hooks and .git/config stay read-only. Plain folder and file entries of permissions.deniedPaths are hidden from commands; globs are not. Reads are not restricted, nor is the network unless runtime.sandboxNetwork says so, and services reachable by socket or Mach lookup can still act for a command. Background jobs are sandboxed too.${RESTART}`,
    ui: { tab: "Runtime", group: "Commands", label: "Command sandbox" },
    ...knob,
  }),
);

export const sandboxNetwork = sensitive(
  choiceSetting({
    id: "runtime.sandboxNetwork",
    default: "allow",
    options: ["allow", "block"] as const,
    description: `Whether sandboxed commands may use the network. "block" gives them none: sandbox-exec denies network access, bubblewrap unshares the network namespace. The SSH agent is hidden too. Sockets of services that could act for a command (Docker, Podman, and on Linux D-Bus and systemd) are hidden whatever this says; other Unix sockets may stay reachable. It has no effect when runtime.sandbox is off; with "auto" and no working sandbox, commands are refused.${RESTART}`,
    ui: { tab: "Runtime", group: "Commands", label: "Command network" },
    ...knob,
  }),
);

export const sandboxHiddenFolders = sensitive(
  textSetting({
    id: "runtime.sandboxHiddenFolders",
    default: "~/.ssh,~/.aws,~/.gnupg",
    empty: true,
    pattern: LIST,
    expect: "a comma-separated list of folders or files",
    description: `Secret folders and files a sandboxed command cannot read; "~" is your home folder. SyPi's own folder and state are hidden whatever this says.${RESTART}`,
    ui: { tab: "Runtime", group: "Commands", label: "Folders hidden from commands" },
    ...knob,
  }),
);

export const sandboxGitOverSsh = sensitive(
  boolSetting({
    id: "runtime.sandboxGitOverSsh",
    default: false,
    description: `Lets sandboxed commands read ~/.ssh, so git can push and fetch over ssh with your key files.${RESTART}`,
    ui: { tab: "Runtime", group: "Commands", label: "Sandbox: git over ssh" },
    ...knob,
  }),
);

const pluginSandbox = sensitive(
  boolSetting({
    id: "plugins.sandbox",
    default: true,
    description: `Run plugins other than the official ones in an operating-system sandbox (sandbox-exec on macOS, bubblewrap on Linux), each in a process of its own. One that declares no direct use of this computer gets no network and no files but its own package and state; a declaration opens only its kind. Such a plugin does not start when the sandbox cannot. Has no effect on Windows, which has no sandbox.${RESTART}`,
    ui: { tab: "Runtime", group: "Commands", label: "Plugin sandbox" },
    ...knob,
  }),
);

export const COMMAND_SAFETY_SETTINGS = [
  sandboxMode,
  sandboxNetwork,
  sandboxHiddenFolders,
  sandboxGitOverSsh,
  pluginSandbox,
  commandDeny,
  commandAsk,
  gitGuard,
  gitGuardAllow,
  gitGuardDeny,
  commandSplitAnd,
  commandNonInteractive,
  commandDirenv,
] as const;

/** The command safety choices the runtime is launched with, as its `--tuning` argument reads them. */
export function commandSafetyTuning(get: ReadSetting): Record<string, unknown> {
  return {
    commandDeny: commaList(get(commandDeny)),
    commandAsk: commaList(get(commandAsk)),
    commandSplitAnd: get(commandSplitAnd),
    commandNonInteractive: get(commandNonInteractive),
    commandDirenv: get(commandDirenv),
    sandboxMode: get(sandboxMode),
    sandboxNetwork: get(sandboxNetwork),
    sandboxHiddenFolders: commaList(get(sandboxHiddenFolders)),
    sandboxGitOverSsh: get(sandboxGitOverSsh),
    pluginSandbox: get(pluginSandbox),
    gitGuard: get(gitGuard),
    gitGuardAllow: commaList(get(gitGuardAllow)),
    gitGuardDeny: commaList(get(gitGuardDeny)),
  };
}
