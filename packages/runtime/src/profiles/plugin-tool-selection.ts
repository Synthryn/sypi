import {
  isPluginHostSelections,
  type PluginHostSelections,
} from "../../../protocol/src/plugin-customization-contract.ts";

/** Model tools a profile can offer; the host refuses a longer selection. */
export const MAX_SELECTED_PLUGIN_TOOLS = 32;

/** The profile's host selections as stored, or the core defaults when it holds none. */
export function hostSelectionsOf(stored: unknown): PluginHostSelections {
  return isPluginHostSelections(stored) ? stored : { loop: { kind: "core" }, tools: [] };
}

/**
 * The selections after a package is turned on (its tools join, up to the cap) or off (its tools
 * leave). Selecting a tool only offers it to the model; each call still asks for consent.
 */
export function withPackageTools(
  stored: unknown,
  origin: string,
  packageId: string,
  tools: readonly string[] | undefined,
): PluginHostSelections {
  const current = hostSelectionsOf(stored);
  const ours = (selector: { origin: string; packageId: string }): boolean =>
    selector.origin === origin && selector.packageId === packageId;
  const mine = current.tools.filter(ours);
  const added = (tools ?? [])
    .filter((id) => !mine.some((selector) => selector.contributionId === id))
    .map((contributionId) => ({ origin, packageId, contributionId }));
  const joined = tools === undefined ? [] : [...mine, ...added];
  return {
    ...current,
    tools: [...current.tools.filter((selector) => !ours(selector)), ...joined].slice(
      0,
      MAX_SELECTED_PLUGIN_TOOLS,
    ),
  };
}
