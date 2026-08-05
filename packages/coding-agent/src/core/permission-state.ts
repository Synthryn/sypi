import { basename } from "node:path";
import { getAgentDir } from "../config.ts";
import {
  resolveEffectiveProfile,
  type EffectiveProfile,
  type EffectiveProfileOptions,
} from "./profile.ts";
import {
  PermissionRulesetStore,
  type PermissionRulesetStoreOptions,
} from "./permission-ruleset-store.ts";
import type { PermissionRule } from "./permission-rules.ts";
import { extensionStateDir } from "./state-paths.ts";

const RULESET_NAME = /^[a-z0-9][a-z0-9._-]{0,47}$/i;
const SECRET_FILE_PATTERNS: readonly RegExp[] = [
  /^\.env$/,
  /^\.env\..+/,
  /\.pem$/,
  /\.key$/,
  /^id_rsa/,
  /^id_ed25519/,
  /^credentials$/,
  /^\.npmrc$/,
  /^\.netrc$/,
  /service-account.*\.json$/,
  /^secrets\./,
  /^\.htpasswd$/,
];
// `.git/config` holds credentials whenever a remote is an https url with a token
// in it, which is the normal shape after `gh auth` or a CI checkout.
// Keep in sync with the identical list in core/secrets.ts.
const SECRET_PATH_PATTERNS: readonly RegExp[] = [
  /\.aws\/credentials$/,
  /\.ssh\/[^/]+$/,
  /\.git\/config$/,
];

type ProfileResolver = (options: EffectiveProfileOptions) => EffectiveProfile;

export interface PermissionStateOptions {
  readonly agentDir?: () => string;
  readonly directory?: () => string;
  readonly resolveProfile?: ProfileResolver;
  readonly rulesets?: Omit<PermissionRulesetStoreOptions, "directory">;
}

/** Package-owned paths, profile selection, and persistence for permission rulesets. */
export class PermissionState {
  readonly #agentDir: () => string;
  readonly #directory: () => string;
  readonly #resolveProfile: ProfileResolver;
  readonly #rulesets: PermissionRulesetStore;

  constructor(options: PermissionStateOptions = {}) {
    this.#agentDir = options.agentDir ?? getAgentDir;
    this.#directory = options.directory ?? (() => extensionStateDir("permissions"));
    this.#resolveProfile = options.resolveProfile ?? resolveEffectiveProfile;
    this.#rulesets = new PermissionRulesetStore({
      ...options.rulesets,
      directory: this.#directory,
    });
  }

  directory(): string {
    return this.#directory();
  }

  activeRuleset(cwd: string, projectTrusted: boolean): string {
    const profile = this.#resolveProfile({
      agentDir: this.#agentDir(),
      cwd,
      projectTrusted,
    });
    const permissions = profile.body["permissions"];
    return typeof permissions === "string" && RULESET_NAME.test(permissions)
      ? permissions
      : "personal";
  }

  path(name: string): string {
    return this.#rulesets.path(name);
  }

  load(name: string): PermissionRule[] {
    return this.#rulesets.load(name);
  }

  append(name: string, rule: PermissionRule): void {
    this.#rulesets.append(name, rule);
  }

  list(): string[] {
    return this.#rulesets.list();
  }

  write(name: string, rules: readonly PermissionRule[]): void {
    this.#rulesets.write(name, rules);
  }
}

/** File-name-only secret classification for permission prompts. */
export function isPermissionSecretFile(path: string): boolean {
  const name = basename(path);
  return (
    SECRET_FILE_PATTERNS.some((pattern) => pattern.test(name)) ||
    SECRET_PATH_PATTERNS.some((pattern) => pattern.test(path))
  );
}
