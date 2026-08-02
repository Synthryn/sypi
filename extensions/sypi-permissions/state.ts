/** Permission state adapter kept with the extension's policy surface. */
import { readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import {
  extensionStateDir,
  getAgentDir,
  PermissionRulesetStore,
  resolveEffectiveProfile,
  type PermissionRule,
} from "@synthryn/sypi-coding-agent";

const RULESET_NAME = /^[a-z0-9][a-z0-9._-]{0,47}$/i;
const store = new PermissionRulesetStore({ directory: () => permissionsDir() });

function validRuleset(name: string): string {
  if (!RULESET_NAME.test(name))
    throw new Error(`invalid permission ruleset name ${JSON.stringify(name)}`);
  return name;
}

export function permissionsDir(): string {
  return extensionStateDir("permissions");
}

export function activeRuleset(cwd: string, projectTrusted: boolean): string {
  const profile = resolveEffectiveProfile({ agentDir: getAgentDir(), cwd, projectTrusted });
  const permissions = profile.body["permissions"];
  return typeof permissions === "string" && RULESET_NAME.test(permissions)
    ? permissions
    : "personal";
}

export function rulesetPath(name: string): string {
  return join(permissionsDir(), `${validRuleset(name)}.jsonl`);
}

export function loadRuleset(name: string): PermissionRule[] {
  return store.load(validRuleset(name));
}

export function appendRulesetRule(name: string, rule: PermissionRule): void {
  store.append(validRuleset(name), rule);
}

export function listRulesets(): string[] {
  try {
    return readdirSync(permissionsDir())
      .filter((entry) => entry.endsWith(".jsonl"))
      .map((entry) => entry.slice(0, -".jsonl".length))
      .filter((name) => RULESET_NAME.test(name))
      .toSorted();
  } catch {
    return [];
  }
}

export function writeRuleset(name: string, rules: readonly PermissionRule[]): void {
  const body = rules.map((rule) => JSON.stringify(rule)).join("\n");
  writeFileSync(rulesetPath(name), rules.length === 0 ? "" : `${body}\n`);
  store.reset();
}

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
const SECRET_PATH_PATTERNS: readonly RegExp[] = [/\.aws\/credentials$/, /\.ssh\/[^/]+$/];

/** File-name-only secret protection for permission prompts. */
export function isSecretFile(path: string): boolean {
  const name = basename(path);
  return (
    SECRET_FILE_PATTERNS.some((pattern) => pattern.test(name)) ||
    SECRET_PATH_PATTERNS.some((pattern) => pattern.test(path))
  );
}
