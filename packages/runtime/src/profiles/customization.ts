import { createHash } from "node:crypto";
import { parseControlFrame } from "../../../protocol/src/session-contract.ts";
import { profilePluginSettings } from "./plugin-packages.ts";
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

import { resolvePluginExecutionOrder, pluginExecutionRank } from "./plugin-order.ts";
export interface PluginCustomizationResolution {
  readonly loop: PluginLoopChoice;
  readonly tools: readonly PluginSelector[];
  readonly provider: PluginProviderChoice | null;
  readonly layout: readonly PluginSlotSelection[];
  readonly bindings: readonly (Pick<
    ContributionRecord,
    "key" | "package" | "registrationId" | "revision"
  > & { readonly descriptorSha256: string })[];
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
        descriptorSha256: createHash("sha256")
          .update(dataIdentity(record.descriptor))
          .digest("hex"),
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
  const requestedOrder = profile.sections.pluginConfiguration.values["hostExecutionOrder"];
  const { order } = resolvePluginExecutionOrder(
    Array.isArray(requestedOrder) ? requestedOrder : [],
    available,
  );
  for (const record of available
    .filter(
      (item) =>
        item.state === "eligible" &&
        (item.descriptor.kind === "transforming-hook" || item.descriptor.kind === "controller"),
    )
    .toSorted(
      (a, b) =>
        pluginExecutionRank(order, a.key.origin, a.key.packageId) -
          pluginExecutionRank(order, b.key.origin, b.key.packageId) ||
        a.key.contributionId.localeCompare(b.key.contributionId),
    )) {
    if (
      record.descriptor.kind === "transforming-hook" &&
      record.descriptor.phase === "tool.after_result"
    )
      resultProjectionPolicies(profile, record.key.origin, record.key.packageId);
    bindings.push({
      key: record.key,
      package: record.package,
      registrationId: record.registrationId,
      revision: record.revision,
      descriptorSha256: createHash("sha256").update(dataIdentity(record.descriptor)).digest("hex"),
    });
  }
  return Object.freeze({
    loop,
    provider: provider ?? null,
    tools: Object.freeze(tools),
    layout: Object.freeze(slots),
    bindings: Object.freeze(bindings),
    warnings: Object.freeze(warnings),
  });
}

type Producer = "read" | "search" | "command";
const producers = ["read", "search", "command"] as const;
function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function resultProjectionPolicies(
  profile: ResolvedProfile,
  origin: string,
  packageId: string,
): Record<Producer, { enabled: boolean; maxBytes: number }> {
  const value =
    profilePluginSettings(profile).find(
      (entry) => entry.origin === origin && entry.packageId === packageId,
    )?.value ?? null;
  const configured = object(value) ? value["resultProjection"] : undefined;
  if (
    configured !== undefined &&
    (!object(configured) ||
      Object.keys(configured).some((key) => !producers.includes(key as Producer)))
  )
    throw new TypeError("invalid per-tool result projection settings");
  const result = {} as Record<Producer, { enabled: boolean; maxBytes: number }>;
  for (const producer of producers) {
    const selected: unknown = configured?.[producer];
    if (
      selected !== undefined &&
      (!object(selected) ||
        Object.keys(selected).some((key) => key !== "enabled" && key !== "maxBytes") ||
        (selected["enabled"] !== undefined && typeof selected["enabled"] !== "boolean") ||
        (selected["maxBytes"] !== undefined &&
          (typeof selected["maxBytes"] !== "number" ||
            !Number.isSafeInteger(selected["maxBytes"]) ||
            selected["maxBytes"] < 1 ||
            selected["maxBytes"] > 4096)))
    )
      throw new TypeError("invalid per-tool result projection policy");
    result[producer] = {
      enabled:
        object(selected) && typeof selected["enabled"] === "boolean" ? selected["enabled"] : true,
      maxBytes:
        object(selected) && typeof selected["maxBytes"] === "number" ? selected["maxBytes"] : 4096,
    };
  }
  return result;
}

function selection({ loop, provider, tools, layout }: PluginCustomizationResolution) {
  return { loop, provider, tools, layout };
}
function dataIdentity(value: unknown): string {
  return parseControlFrame(Buffer.from(`${JSON.stringify(value)}\n`)).logicalIdentity;
}
/** Explicit Resume may replace ephemeral IDs, never the admitted package or descriptor. */
export function restorePluginCustomization(
  frozen: PluginCustomizationResolution,
  current: PluginCustomizationResolution,
): PluginCustomizationResolution | undefined {
  if (
    dataIdentity(selection(frozen)) !== dataIdentity(selection(current)) ||
    frozen.bindings.length !== current.bindings.length
  )
    return undefined;
  const bindings: PluginCustomizationResolution["bindings"][number][] = [];
  const used = new Set<number>();
  for (const expected of frozen.bindings) {
    if (typeof expected.descriptorSha256 !== "string") return undefined;
    const index = current.bindings.findIndex(
      (binding, position) =>
        !used.has(position) &&
        binding.key.origin === expected.key.origin &&
        binding.key.packageId === expected.key.packageId &&
        binding.key.contributionId === expected.key.contributionId &&
        binding.package.digest === expected.package.digest &&
        binding.descriptorSha256 === expected.descriptorSha256,
    );
    const actual = current.bindings[index];
    if (!actual) return undefined;
    used.add(index);
    bindings.push(actual);
  }
  return Object.freeze({ ...frozen, bindings: Object.freeze(bindings) });
}
