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

/**
 * The permission prompt's name for the credential-file classification. It must stay the
 * same rule core/secrets.ts masks with: a shape masked there but waved through here would
 * put a credential in front of the user as an ordinary read.
 */
export { isSecretFile as isPermissionSecretFile } from "./secrets.ts";
