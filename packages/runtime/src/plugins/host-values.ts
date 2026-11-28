import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { PluginHostValue } from "../../../protocol/src/schemas/plugin-manifest.ts";
import { offeredSshAgent } from "./ssh-agent.ts";
import { userThemesDirectory } from "./user-themes.ts";

export interface HostValueContext {
  readonly stateDirectory: string;
  readonly workspaceId: string;
  readonly packageId: string;
  readonly processEnv: Readonly<Record<string, string | undefined>>;
}

function packageSettings({ stateDirectory, packageId, workspaceId }: HostValueContext) {
  let settings: Record<string, unknown> = {};
  try {
    settings = JSON.parse(readFileSync(join(stateDirectory, `${packageId}.json`), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return { SYPI_PLUGIN_SETTINGS: JSON.stringify({ ...settings, workspace: workspaceId }) };
}

function dataDirectory({ stateDirectory, packageId }: HostValueContext) {
  const directory = join(stateDirectory, "data", packageId);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return { SYPI_PLUGIN_DATA_DIR: directory };
}

const providers: Record<PluginHostValue, (context: HostValueContext) => Record<string, string>> = {
  userThemesDirectory: ({ stateDirectory }) => {
    const themes = userThemesDirectory(stateDirectory);
    return themes === undefined ? {} : { SYPI_PLUGIN_THEMES_DIR: themes };
  },
  sshAgentSocket: ({ processEnv }) => offeredSshAgent(processEnv),
  packageSettings,
  dataDirectory,
};

/** The environment a package receives for the host values its manifest declares, and nothing else. */
export function hostValueEnvironment(
  declared: readonly PluginHostValue[] | undefined,
  context: HostValueContext,
): Record<string, string> {
  return Object.assign({}, ...(declared ?? []).map((value) => providers[value](context)));
}
