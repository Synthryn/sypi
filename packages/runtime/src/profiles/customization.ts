import {
  isPluginHostSelections,
  isPluginProviderChoice,
  isPluginSlotSelections,
  type PluginLoopChoice,
  type PluginProviderChoice,
  type PluginSelector,
  type PluginSlotSelection,
} from "../../../protocol/src/plugin-customization-contract.ts";
import type { ContributionRecord } from "../plugins/contribution-registry.ts";
import type { ResolvedProfile } from "./resolve.ts";

export interface PluginCustomizationResolution {
  readonly loop: PluginLoopChoice;
  readonly tools: readonly PluginSelector[];
  readonly provider: PluginProviderChoice | null;
  readonly layout: readonly PluginSlotSelection[];
  readonly bindings: readonly Pick<
    ContributionRecord,
    "key" | "package" | "registrationId" | "revision"
  >[];
  readonly warnings: readonly string[];
}
/** Resolve once before admission persistence; selections never enable packages or grant authority. */
export function resolvePluginCustomization(
  profile: ResolvedProfile,
  available: readonly ContributionRecord[],
): PluginCustomizationResolution {
  const selections: unknown = profile.sections.pluginConfiguration.values["hostSelections"];
  const provider: unknown = profile.sections.authReferences.values["providerChoice"];
  const layout: unknown = profile.sections.appearance.values["hostLayout"];
  if (selections !== undefined && !isPluginHostSelections(selections))
    throw new TypeError("invalid host-owned plugin selections");
  if (provider !== undefined && !isPluginProviderChoice(provider))
    throw new TypeError("invalid provider selection");
  if (layout !== undefined && !isPluginSlotSelections(layout))
    throw new TypeError("invalid layout selection");
  const bindings: PluginCustomizationResolution["bindings"][number][] = [];
  const find = (selector: PluginSelector, kind: ContributionRecord["descriptor"]["kind"]) => {
    const matches = available.filter(
      (record) =>
        record.state === "eligible" &&
        record.descriptor.kind === kind &&
        record.key.origin === selector.origin &&
        record.key.packageId === selector.packageId &&
        record.key.contributionId === selector.contributionId,
    );
    if (matches.length > 1) throw new TypeError("ambiguous customization selection");
    const record = matches[0];
    if (record)
      bindings.push({
        key: record.key,
        package: record.package,
        registrationId: record.registrationId,
        revision: record.revision,
      });
    return record;
  };
  const warnings: string[] = [];
  let loop: PluginLoopChoice = selections?.loop ?? { kind: "core" };
  if (loop.kind === "extension" && !find(loop.selector, "loop")) {
    warnings.push(
      `Selected loop ${loop.selector.packageId}/${loop.selector.contributionId} is unavailable; SyPi uses the core loop for this admission.`,
    );
    loop = { kind: "core" };
  }
  if (provider?.kind === "extension" && !find(provider.selector, "provider"))
    throw new TypeError(
      `Selected provider ${provider.selector.packageId}/${provider.selector.contributionId} is unavailable; select a provider before submitting.`,
    );
  const slots = (layout ?? []).map((slot) => ({
    ...slot,
    contents: slot.contents.filter((selector) => {
      if (find(selector, "layout")) return true;
      warnings.push(
        `Selected layout ${selector.packageId}/${selector.contributionId} is unavailable; SyPi restores the core ${slot.slot} layout.`,
      );
      return false;
    }),
  }));
  const tools = (selections?.tools ?? []).filter((selector) => find(selector, "tool"));
  return Object.freeze({
    loop,
    provider: provider ?? null,
    tools: Object.freeze(tools),
    layout: Object.freeze(slots),
    bindings: Object.freeze(bindings),
    warnings: Object.freeze(warnings),
  });
}
