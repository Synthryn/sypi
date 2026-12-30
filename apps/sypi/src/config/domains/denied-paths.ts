import { choiceSetting, sensitive, textSetting, type ReadSetting, commaList } from "../registry.ts";

const ENTRY = "[^,\\u0000-\\u001f]*[^,\\s\\u0000-\\u001f][^,\\u0000-\\u001f]*";

// Sensitive like the other lists that narrow what the agent may do: a project file could otherwise
// empty the list (a project value replaces the whole list), so only the trusted layers set it.
export const deniedPaths = sensitive(
  textSetting({
    id: "permissions.deniedPaths",
    default: "~/.ssh,~/.aws,~/.gnupg",
    empty: true,
    pattern: new RegExp(`^${ENTRY}(?:,${ENTRY})*$`, "u"),
    expect: "a comma-separated list of folders or globs",
    description:
      "Folders and globs the agent can never read, change or run a command in, whatever a permission or approval mode says. A relative entry is under the workspace, ~ is your home folder, an absolute path is used as it is; a folder covers everything below it, * ? [a-z] and ** work in globs, and a name with no / matches at any depth. Links are followed first, so a link into a denied folder is refused too. Denied files are left out of listings and searches. Entries are separated by commas, so a glob cannot use {a,b}. Read when the runtime starts.",
    ui: { tab: "Permissions", group: "Path rules", label: "Paths always refused" },
    scopes: ["global"],
    hot: false,
  }),
);

const envFiles = sensitive(
  choiceSetting({
    id: "permissions.envFiles",
    default: "ask",
    options: ["ask", "allow", "deny"] as const,
    description:
      'What happens when the agent reads, edits or writes a secret file (.env, .env.<name>, <name>.env, .envrc, .netrc, .npmrc, .pypirc, .git-credentials, Docker config, kubeconfig, private keys and *.pem, *.key, *.p12, *.pfx; names ending .example, .sample, .template or .dist are templates and are left alone) with the file tools. "ask" asks you each time with Yes, No, Always and Never; Always and Never are remembered by the runtime and stop the question (delete settings/env-files.json in the runtime state folder to be asked again). "allow" and "deny" never ask and win over a remembered answer. With no one to ask, the file is refused. Commands that read such a file are not covered. Read when the runtime starts.',
    ui: { tab: "Permissions", group: "Path rules", label: "Secret files" },
    scopes: ["global"],
    hot: false,
  }),
);

export const DENIED_PATH_SETTINGS = [deniedPaths, envFiles] as const;

/** The path denylist the runtime is launched with, as its `--tuning` argument reads it. */
export function deniedPathsTuning(get: ReadSetting): Record<string, unknown> {
  return {
    envFiles: get(envFiles),
    deniedPaths: commaList(get(deniedPaths)),
  };
}
