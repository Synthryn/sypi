import type { Configuration } from "./config.ts";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { discover, type Problem, type SkillPackage } from "./skill.ts";

const PATH = "/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/snap/bin";
const CLONE_MS = 60_000;

export interface Fetched {
  readonly skills: SkillPackage[];
  readonly problems: Problem[];
  /** Where it came from, as shown to the user. */
  readonly label: string;
  readonly commit?: string;
}

export type Location =
  | { readonly kind: "folder"; readonly path: string }
  | { readonly kind: "git"; readonly url: string; readonly ref?: string };

/** A local folder, or a git URL over https, ssh or file (`url#ref` picks a branch or tag). */
export function locate(source: string, workspace: string): Location {
  const text = source.trim();
  if (text === "") throw new Error("Name a git URL or a folder to read skills from");
  const expanded = text === "~" || text.startsWith("~/") ? join(homedir(), text.slice(1)) : text;
  const folder = resolve(workspace, expanded);
  if (!/^[a-z][a-z0-9+.-]*:\/\//iu.test(text) && !/^[^/@\s]+@[^/:\s]+:/u.test(text)) {
    if (existsSync(folder) && statSync(folder).isDirectory())
      return { kind: "folder", path: folder };
    if (!text.includes(":") || /^[A-Za-z]:[\\/]/u.test(text))
      throw new Error(`${text} is not a folder`);
  }
  const hash = text.lastIndexOf("#");
  const url = hash > 0 ? text.slice(0, hash) : text;
  const ref = hash > 0 ? text.slice(hash + 1) : undefined;
  if (ref !== undefined && !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/u.test(ref))
    throw new Error("The ref after # must be a plain branch or tag name");
  if (
    !/^(?:https:\/\/|ssh:\/\/|file:\/\/\/)/iu.test(url) &&
    !/^[^/@\s:]+@[^/:\s]+:[^\s]+$/u.test(url)
  )
    throw new Error("Use an https://, ssh:// or git@host:path URL, or a folder path");
  if (/^[a-z]+:\/\/[^/]*:[^/]*@/iu.test(url))
    throw new Error("Do not put a password in the URL; use ssh keys or a git credential helper");
  if (url.startsWith("-")) throw new Error("Invalid URL");
  return { kind: "git", url, ...(ref === undefined ? {} : { ref }) };
}

/** `host/path` of a location without credentials, for display and for the install record. */
export function describe(location: Location): string {
  if (location.kind === "folder") return location.path;
  const bare = location.url.replace(/^[a-z]+:\/\/(?:[^@/]+@)?/iu, "").replace(/^[^@/\s]+@/u, "");
  return `${bare.replace(":", "/").replace(/\.git$/u, "")}${location.ref ? `#${location.ref}` : ""}`;
}

type GitAccess = Partial<Pick<Configuration, "sshCommand" | "gitCredentials">>;

function git(args: readonly string[], cwd: string, access: GitAccess) {
  // The runtime hands a declared agent socket over under this name.
  const socket = process.env["SYPI_PLUGIN_SSH_AUTH_SOCK"];
  return new Promise<string>((done, fail) => {
    execFile(
      "git",
      args,
      {
        cwd,
        timeout: CLONE_MS,
        maxBuffer: 1 << 20,
        env: {
          PATH: process.env["PATH"] ?? PATH,
          HOME: homedir(),
          GIT_TERMINAL_PROMPT: "0",
          GIT_ALLOW_PROTOCOL: "https:ssh:file",
          GIT_CONFIG_NOSYSTEM: "1",
          // A global filter or alias would run programs on a repository from a stranger.
          ...(access.gitCredentials ? {} : { GIT_CONFIG_GLOBAL: "/dev/null" }),
          GIT_SSH_COMMAND: access.sshCommand ?? "ssh -o BatchMode=yes",
          ...(socket ? { SSH_AUTH_SOCK: socket } : {}),
        },
      },
      (error, stdout, stderr) => {
        if (error) {
          fail(new Error(`git ${args[0]} failed: ${(stderr || error.message).trim().slice(-400)}`));
          return;
        }
        done(stdout);
      },
    );
  });
}

/**
 * Reads the skills a source offers. A git source is cloned shallow into a throwaway folder (no
 * hooks, no submodules, no checkout filters beyond the defaults) that is deleted before returning;
 * a folder is read in place.
 */
export async function fetchSkills(
  location: Location,
  scratch: string,
  access: GitAccess = {},
): Promise<Fetched> {
  if (location.kind === "folder") return { ...discover(location.path), label: describe(location) };
  const parent = mkdtempSync(join(scratch, "clone-"));
  try {
    const target = join(parent, "repo");
    await git(
      [
        "clone",
        "--depth=1",
        "--no-tags",
        "--single-branch",
        "--template=",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.symlinks=false",
        "-c",
        "protocol.allow=never",
        "-c",
        "protocol.https.allow=always",
        "-c",
        "protocol.ssh.allow=always",
        "-c",
        "protocol.file.allow=always",
        ...(location.ref ? ["--branch", location.ref] : []),
        "--",
        location.url,
        target,
      ],
      parent,
      access,
    );
    const commit = (await git(["rev-parse", "HEAD"], target, access)).trim();
    return { ...discover(target), label: describe(location), commit };
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
}
