import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { PluginHostValue } from "../../../protocol/src/schemas/plugin-manifest.ts";
import { setAside } from "../storage/set-aside.ts";
import { offeredSshAgent } from "./ssh-agent.ts";
import { userThemesDirectory } from "./user-themes.ts";
import { parseJsonObject } from "../../../protocol/src/value-guards.ts";

interface HostValueContext {
  readonly stateDirectory: string;
  readonly workspaceId: string;
  readonly packageId: string;
  readonly packageOrigin: string;
  readonly processEnv: Readonly<Record<string, string | undefined>>;
  /** The package's admitted settings in the starting profile, when it has any. */
  readonly configuration?: unknown;
  /** Told when host-owned state was set aside or left behind and a default used instead. */
  readonly notify?: (message: string) => void;
}

function packageSettings({ stateDirectory, packageId, workspaceId, notify }: HostValueContext) {
  const file = join(stateDirectory, `${packageId}.json`);
  let text: string | undefined;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  let settings: Record<string, unknown> = {};
  if (text !== undefined)
    try {
      settings = parseJsonObject(text, `${packageId} settings`);
    } catch {
      const aside = setAside(file);
      notify?.(
        `${file} did not hold a JSON object; it was moved to ${aside} and defaults are used`,
      );
    }
  return { SYPI_PLUGIN_SETTINGS: JSON.stringify({ ...settings, workspace: workspaceId }) };
}

/**
 * The package's own data folder. A package is its origin and id together, so only SyPi's own origin
 * gets the plain id; "@" cannot occur in an id, which keeps the two kinds of name apart.
 */
export function pluginDataFolder(
  stateDirectory: string,
  { origin, id }: { readonly origin: string; readonly id: string },
): string {
  const plain = origin === `local:sypi-${id}` && id === id.toLowerCase();
  const digest = createHash("sha256")
    .update(JSON.stringify([origin, id]))
    .digest("hex");
  return join(stateDirectory, "data", plain ? id : `${id}@${digest.slice(0, 16)}`);
}

function dataDirectory({ stateDirectory, packageId, packageOrigin, notify }: HostValueContext) {
  const directory = pluginDataFolder(stateDirectory, { origin: packageOrigin, id: packageId });
  const shared = join(stateDirectory, "data", packageId);
  // Not moved: a package of another origin with the same id may own it.
  if (directory !== shared && !existsSync(directory) && existsSync(shared))
    notify?.(`${packageId} now keeps its data in ${directory}; files in ${shared} were left there`);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return { SYPI_PLUGIN_DATA_DIR: directory };
}

// HOME is what `os.homedir()` honours.
function homeDirectory({ processEnv }: HostValueContext) {
  const home = processEnv["HOME"];
  return home !== undefined && isAbsolute(home) && !home.includes("\0")
    ? { SYPI_PLUGIN_HOME: home }
    : {};
}

const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/u;

// A list, or comma-separated names or prefixes; malformed entries are dropped.
function variableList(settings: Readonly<Record<string, unknown>>, key: string): string[] {
  const value = settings[key];
  const entries: unknown = typeof value === "string" ? value.split(",") : value;
  if (!Array.isArray(entries)) return [];
  return entries
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => VARIABLE.test(entry));
}

function environmentPassthrough({ processEnv, configuration }: HostValueContext) {
  const settings =
    typeof configuration === "object" && configuration !== null && !Array.isArray(configuration)
      ? (configuration as Readonly<Record<string, unknown>>)
      : {};
  const names = new Set([
    ...variableList(settings, "envPassthroughNames"),
    // The test runner's own name for the same choice.
    ...variableList(settings, "passEnv"),
  ]);
  const prefixes = variableList(settings, "envPassthroughPrefixes");
  const passed: Record<string, string> = {};
  for (const [name, value] of Object.entries(processEnv))
    if (value !== undefined && (names.has(name) || prefixes.some((p) => name.startsWith(p))))
      passed[name] = value;
  return { SYPI_PLUGIN_ENVIRONMENT: JSON.stringify(passed) };
}

const providers: Record<PluginHostValue, (context: HostValueContext) => Record<string, string>> = {
  userThemesDirectory: ({ stateDirectory }) => {
    const themes = userThemesDirectory(stateDirectory);
    return themes === undefined ? {} : { SYPI_PLUGIN_THEMES_DIR: themes };
  },
  sshAgentSocket: ({ processEnv }) => offeredSshAgent(processEnv),
  packageSettings,
  dataDirectory,
  homeDirectory,
  environmentPassthrough,
};

/** Only the host values the manifest declares, and nothing else. */
export function hostValueEnvironment(
  declared: readonly PluginHostValue[] | undefined,
  context: HostValueContext,
): Record<string, string> {
  return Object.assign({}, ...(declared ?? []).map((value) => providers[value](context)));
}
