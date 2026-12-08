import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants as fsConstants, readFileSync, statSync } from "node:fs";
import { delimiter, dirname, join, parse } from "node:path";
import { promisify } from "node:util";
import type { SecretSource } from "../redaction/redactor.ts";

const run = promisify(execFile);
const MAX_ENVRC_BYTES = 1024 * 1024;
const DIRENV_TIMEOUT_MS = 10_000;
/** Names that carry credentials: their .envrc values are masked in everything the runtime shows or stores. */
const CREDENTIAL_NAME = /KEY|TOKEN|SECRET|PASSW|CREDENTIAL|AUTH|COOKIE/iu;

function failureText(error: unknown): string {
  if (
    error instanceof Error &&
    "stderr" in error &&
    typeof error.stderr === "string" &&
    error.stderr !== ""
  ) {
    return error.stderr;
  }
  return error instanceof Error ? error.message : String(error);
}

const NO_EDITOR =
  "/bin/sh -c 'echo \"no interactive editor in agent commands: pass the message or content on the command line (git commit -m, --no-edit)\" >&2; exit 1' sh";

/**
 * What an agent command starts with so nothing can wait for a person: no pager, no editor, no
 * credential or ssh prompt, no colour. `CI` is deliberately not set: tools treat it as "warnings are
 * errors" and change what they run, which is not this setting's job.
 */
export const NON_INTERACTIVE_ENVIRONMENT: Readonly<Record<string, string>> = Object.freeze({
  PAGER: "cat",
  GIT_PAGER: "cat",
  MANPAGER: "cat",
  SYSTEMD_PAGER: "cat",
  GH_PAGER: "cat",
  AWS_PAGER: "",
  GIT_EDITOR: NO_EDITOR,
  GIT_SEQUENCE_EDITOR: NO_EDITOR,
  EDITOR: NO_EDITOR,
  VISUAL: NO_EDITOR,
  GIT_TERMINAL_PROMPT: "0",
  GCM_INTERACTIVE: "never",
  GIT_SSH_COMMAND: "ssh -o BatchMode=yes",
  GH_PROMPT_DISABLED: "1",
  DEBIAN_FRONTEND: "noninteractive",
  NO_COLOR: "1",
  TERM: "dumb",
});

export interface CommandEnvSettings {
  /** Start agent commands with `NON_INTERACTIVE_ENVIRONMENT` (a call can override it). */
  readonly nonInteractive: boolean;
  /** Load a directory's `.envrc` through direnv before an agent command runs there. */
  readonly direnv: boolean;
}

let settings: CommandEnvSettings = Object.freeze({ nonInteractive: true, direnv: false });

/** Installs the process-wide choices; set once at start. */
export function setCommandEnvSettings(next: Partial<CommandEnvSettings>): void {
  settings = Object.freeze({ ...settings, ...next });
}

export function commandEnvSettings(): CommandEnvSettings {
  return settings;
}

/** The defaults a command gets: the call's own choice wins over the setting. */
export function nonInteractiveEnvironment(override?: boolean): Readonly<Record<string, string>> {
  return (override ?? settings.nonInteractive) ? NON_INTERACTIVE_ENVIRONMENT : {};
}

/** What direnv needs from the runtime: a person to ask, and a way to tell them something. */
export interface DirenvPorts {
  /** Whether the person lets `envrc` be loaded; `undefined` when nobody could be asked (asked again later). */
  readonly consent: (envrc: string, signal?: AbortSignal) => Promise<boolean | undefined>;
  readonly inform: (title: string, message: string) => Promise<void> | void;
  readonly signal?: AbortSignal;
}

interface Loaded {
  readonly fingerprint: string;
  readonly env: Readonly<Record<string, string>>;
}

/** The nearest `.envrc` at or above `directory`, the way direnv looks for it. */
export function findEnvrc(directory: string): string | undefined {
  const root = parse(directory).root;
  for (let dir = directory; ; dir = dirname(dir)) {
    const candidate = join(dir, ".envrc");
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Not here; keep climbing.
    }
    if (dir === root || dirname(dir) === dir) return undefined;
  }
}

function findDirenv(path: string | undefined): string | undefined {
  for (const dir of (path ?? "").split(delimiter)) {
    if (dir === "") continue;
    const candidate = join(dir, "direnv");
    try {
      accessSync(candidate, fsConstants.X_OK);
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // Not in this directory.
    }
  }
  return undefined;
}

/**
 * The environment direnv exports for a directory. The `.envrc` is never evaluated here: `direnv
 * export json` does that under its own trust rules, so a file the user has not run `direnv allow`
 * on is not loaded. Results are cached per `.envrc` until its content or mtime changes.
 */
export class DirenvEnvironment {
  readonly #host: () => Readonly<Record<string, string | undefined>>;
  readonly #cache = new Map<string, Loaded>();
  readonly #consent = new Map<string, boolean>();
  readonly #asking = new Map<string, Promise<boolean | undefined>>();
  readonly #told = new Set<string>();
  readonly #secrets = new Set<string>();
  readonly #listeners: (() => void)[] = [];

  constructor(host: () => Readonly<Record<string, string | undefined>> = () => process.env) {
    this.#host = host;
  }

  /** The credential-named values loaded so far, for the redactor to mask. */
  readonly secrets: SecretSource = {
    values: () => [...this.#secrets],
    onChange: (listener) => void this.#listeners.push(listener),
  };

  async load(cwd: string, ports: DirenvPorts): Promise<Record<string, string>> {
    const envrc = findEnvrc(cwd);
    if (envrc === undefined) return {};
    const host = this.#host();
    const direnv = findDirenv(host["PATH"]);
    if (direnv === undefined) {
      await this.#tell(
        `missing:${envrc}`,
        ports,
        ".envrc not loaded",
        `direnv is not installed, so ${envrc} was not loaded.`,
      );
      return {};
    }
    if (!(await this.#allowed(envrc, ports))) return {};

    let fingerprint: string;
    try {
      const { size, mtimeMs } = statSync(envrc);
      if (size > MAX_ENVRC_BYTES) return {};
      fingerprint = `${createHash("sha256").update(readFileSync(envrc)).digest("hex")}:${mtimeMs}`;
    } catch {
      return {};
    }
    const cached = this.#cache.get(envrc);
    if (cached?.fingerprint === fingerprint) return { ...cached.env };

    const clean = Object.fromEntries(
      Object.entries(host).filter((entry): entry is [string, string] => entry[1] !== undefined),
    );
    let stdout: string;
    let stderr: string;
    try {
      ({ stdout, stderr } = await run(direnv, ["export", "json"], {
        cwd: dirname(envrc),
        env: clean,
        encoding: "utf8",
        timeout: DIRENV_TIMEOUT_MS,
        maxBuffer: 4 * 1024 * 1024,
        ...(ports.signal === undefined ? {} : { signal: ports.signal }),
      }));
    } catch (error) {
      const text = failureText(error);
      this.#cache.delete(envrc);
      await this.#tell(
        `failed:${envrc}:${fingerprint}`,
        ports,
        ".envrc not loaded",
        `direnv failed for ${envrc}: ${text.trim().slice(0, 300)}`,
      );
      return {};
    }
    if (/is blocked/iu.test(stderr)) {
      // Not cached: `direnv allow` leaves the file as it is, so the next command must look again.
      this.#cache.delete(envrc);
      await this.#tell(
        `blocked:${envrc}:${fingerprint}`,
        ports,
        ".envrc is blocked",
        `${envrc} is blocked by direnv, so it was not loaded. Run \`direnv allow\` in ${dirname(envrc)} to approve it.`,
      );
      return {};
    }
    const env = this.#parse(stdout, host);
    if (env === undefined) {
      await this.#tell(
        `failed:${envrc}:${fingerprint}`,
        ports,
        ".envrc not loaded",
        `direnv gave no usable environment for ${envrc}.`,
      );
      return {};
    }
    this.#cache.set(envrc, { fingerprint, env });
    return { ...env };
  }

  /** Asked once per `.envrc` and remembered; an answer of nobody is not remembered. */
  async #allowed(envrc: string, ports: DirenvPorts): Promise<boolean> {
    const known = this.#consent.get(envrc);
    if (known !== undefined) return known;
    let asking = this.#asking.get(envrc);
    if (asking === undefined) {
      asking = ports.consent(envrc, ports.signal).finally(() => this.#asking.delete(envrc));
      this.#asking.set(envrc, asking);
    }
    const answer = await asking;
    if (answer !== undefined) this.#consent.set(envrc, answer);
    return answer === true;
  }

  async #tell(key: string, ports: DirenvPorts, title: string, message: string): Promise<void> {
    if (this.#told.has(key)) return;
    this.#told.add(key);
    await ports.inform(title, message);
  }

  /** The variables direnv sets; unset ones (null) and its own bookkeeping are left out. */
  #parse(
    stdout: string,
    host: Readonly<Record<string, string | undefined>>,
  ): Record<string, string> | undefined {
    const text = stdout.trim();
    if (text === "") return {};
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return undefined;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(parsed)) {
      if (typeof value !== "string" || name.startsWith("DIRENV_") || value.includes("\0")) continue;
      env[name] = value;
      if (CREDENTIAL_NAME.test(name) && value !== "" && value !== host[name])
        this.#secrets.add(value);
    }
    if (this.#secrets.size > 0) for (const listener of this.#listeners) listener();
    return env;
  }
}

/**
 * What an agent command starts with before the user's own variables: the no-prompt defaults, then
 * what direnv exports for `cwd` (only with the setting on and a person to ask).
 */
export async function agentCommandEnvironment(
  nonInteractive: boolean | undefined,
  cwd: string,
  ports: Omit<DirenvPorts, "signal"> | undefined,
  signal?: AbortSignal,
): Promise<Record<string, string>> {
  const direnv =
    ports === undefined || !settings.direnv
      ? {}
      : await direnvEnvironment.load(cwd, { ...ports, ...(signal ? { signal } : {}) });
  return { ...nonInteractiveEnvironment(nonInteractive), ...direnv };
}

/** The runtime's own direnv state; its credential values are watched by the redactor. */
export const direnvEnvironment = new DirenvEnvironment();
