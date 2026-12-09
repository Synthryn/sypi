import { mkdirSync, readFileSync } from "node:fs";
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
  readonly processEnv: Readonly<Record<string, string | undefined>>;
  /** The package's admitted settings in the starting profile, when it has any. */
  readonly configuration?: unknown;
  /** Told when damaged host-owned state was set aside and a default used instead. */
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

function dataDirectory({ stateDirectory, packageId }: HostValueContext) {
  const directory = join(stateDirectory, "data", packageId);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return { SYPI_PLUGIN_DATA_DIR: directory };
}

/** The runtime's own home (its HOME, which `os.homedir()` honours); nothing when unset, relative or not a path. */
function homeDirectory({ processEnv }: HostValueContext) {
  const home = processEnv["HOME"];
  return home !== undefined && isAbsolute(home) && !home.includes("\0")
    ? { SYPI_PLUGIN_HOME: home }
    : {};
}

const VARIABLE = /^[A-Za-z_][A-Za-z0-9_]*$/u;

/** Comma-separated variable names (or prefixes) from a settings field; malformed entries are dropped. */
function variableList(settings: Readonly<Record<string, unknown>>, key: string): string[] {
  const value = settings[key];
  if (typeof value !== "string") return [];
  return value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => VARIABLE.test(entry));
}

/** The runtime's variables the user named in the package's own settings, as they were at start. */
function environmentPassthrough({ processEnv, configuration }: HostValueContext) {
  const settings =
    typeof configuration === "object" && configuration !== null && !Array.isArray(configuration)
      ? (configuration as Readonly<Record<string, unknown>>)
      : {};
  const names = new Set(variableList(settings, "envPassthroughNames"));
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

/** The environment a package receives for the host values its manifest declares, and nothing else. */
export function hostValueEnvironment(
  declared: readonly PluginHostValue[] | undefined,
  context: HostValueContext,
): Record<string, string> {
  return Object.assign({}, ...(declared ?? []).map((value) => providers[value](context)));
}
