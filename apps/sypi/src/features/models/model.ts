import type { PaletteItem, PaletteSource } from "../palette/results.ts";
import type { ModelsConfig } from "../../config/domains/models.ts";
import type { ModelEntry, ModelListing, ProviderEntry } from "../../runtime/models.ts";
import { searchItems } from "./search.ts";
import { ROLE_LABEL, type RoleBinding } from "../../config/domains/model-roles.ts";
import type { ModelPresetsConfig } from "../../config/domains/model-presets.ts";
import type { TierControl } from "../../config/domains/model-tuning.ts";
import type { ModelRole } from "../../../../../packages/protocol/src/model-controls.ts";
import type { IconId } from "../../theme/tokens.ts";
import { fill } from "../../text/template.ts";
import { failureSource, groupTitle, limitSource } from "./group-title.ts";
import { intelligenceBadge } from "./intelligence.ts";
import { presetItems, presetKeepItems } from "./preset-rows.ts";

/** The glyphs of the active icon pack that stand for what a model can do. */
export type CapabilityIcons = Readonly<Record<Extract<IconId, "bolt" | "eye">, string>>;

/** Whether the favourites name `entry`, by its model id or its display name. */
export const isFavourite = (entry: ModelEntry, config: ModelsConfig): boolean =>
  config.favourites.includes(entry.model) || config.favourites.includes(entry.name);

/** Whether `hidden` names the model, by its id or display name; the model in use is never hidden. */
const isHidden = (entry: ModelEntry, config: ModelsConfig, current: string | undefined): boolean =>
  entry.key !== current &&
  (config.hidden.includes(entry.model) || config.hidden.includes(entry.name));

/** Where a model's provider sits in `providerOrder`, by id or name; unlisted providers come after. */
function providerRank(entry: ModelEntry, order: readonly string[]): number {
  const at = order.findIndex((name) =>
    [entry.provider, entry.providerLabel].some((own) => own.toLowerCase() === name.toLowerCase()),
  );
  return at < 0 ? order.length : at;
}

/**
 * The models the picker and the cycle key offer: not hidden, listed providers first, and within a
 * provider the newest release first (undated last, in the order the runtime gave).
 */
export function visibleModels(
  listing: Extract<ModelListing, { ok: true }>,
  config: ModelsConfig,
): ModelEntry[] {
  const byProvider = new Map<string, ModelEntry[]>();
  for (const entry of listing.models) {
    if (isHidden(entry, config, listing.current)) continue;
    const own = byProvider.get(entry.provider);
    if (own === undefined) byProvider.set(entry.provider, [entry]);
    else own.push(entry);
  }
  return [...byProvider.values()]
    .map((own) =>
      // Dates are YYYY-MM-DD, so text order is date order; the sort is stable for ties.
      own.toSorted((a, b) => (b.releaseDate ?? "").localeCompare(a.releaseDate ?? "")),
    )
    .toSorted(
      (a, b) =>
        providerRank(a[0] as ModelEntry, config.providerOrder) -
        providerRank(b[0] as ModelEntry, config.providerOrder),
    )
    .flat();
}

/** A context window as people write it: 512, 32k, 1.5M. */
export function tokensText(tokens: number): string {
  if (tokens >= 1_000_000) return `${Number((tokens / 1_000_000).toFixed(1))}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`;
  return String(tokens);
}

/** A dollar amount: cents above a dollar, three places below, never a bare 0. */
export const usdText = (usd: number): string =>
  usd > 0 && usd < 0.001 ? "<0.001" : String(Number(usd.toFixed(usd < 1 ? 3 : 2)));

/** The price band of an input price: the symbol of how many limits it has reached. */
function priceBand(input: number, config: ModelsConfig): string {
  const symbols = config.costBands.split(",").map((symbol) => symbol.trim());
  const reached = config.costLimits.split(",").filter((limit) => input >= Number(limit)).length;
  return symbols[Math.min(reached, symbols.length - 1)] ?? "";
}

/** The capabilities a model has, said together: vision, reasoning, intelligence, tools. */
function capabilitiesOf(entry: ModelEntry, config: ModelsConfig, icons: CapabilityIcons): string {
  const reasons = entry.efforts.length > 0 || entry.thinking.length > 0;
  return [
    config.showVision && entry.vision === true ? fill(config.visionBadge, { icon: icons.eye }) : "",
    config.showReasoning && reasons
      ? fill(entry.efforts.length > 0 ? config.reasoningBadge : config.thinkingBadge, {
          icon: icons.bolt,
          levels: entry.efforts.join("/"),
        })
      : "",
    config.showReasoning ? intelligenceBadge(entry, config) : "",
    entry.tools === true ? config.toolsBadge : "",
  ]
    .filter((part) => part !== "")
    .join(config.capabilitySeparator);
}

/** What the picker says of one model, each part switched by its setting; empty parts are left out. */
export function badgesOf(
  entry: ModelEntry,
  config: ModelsConfig,
  state: {
    readonly current: boolean;
    readonly favourite: boolean;
    readonly roles?: readonly ModelRole[];
  },
  icons: CapabilityIcons,
): string[] {
  const price = entry.pricing;
  const chosen = entry.chosenContextWindow;
  const parts = [
    state.current ? config.currentBadge : "",
    state.favourite ? config.favouriteBadge : "",
    entry.deprecated === true ? config.deprecatedBadge : "",
    state.roles !== undefined && state.roles.length > 0
      ? fill(config.roleBadge, { roles: state.roles.map((role) => ROLE_LABEL[role]).join(", ") })
      : "",
    config.showContext && entry.contextWindowRefused !== undefined
      ? fill(config.windowRefusedBadge, { reason: entry.contextWindowRefused })
      : "",
    config.showContext && chosen !== undefined
      ? fill(config.windowBadge, { tokens: tokensText(chosen) })
      : config.showContext && entry.contextWindow !== null
        ? fill(config.contextBadge, { tokens: tokensText(entry.contextWindow) })
        : "",
    config.showCost && typeof entry.fullWindowInputUsd === "number"
      ? fill(config.fullWindowBadge, { usd: usdText(entry.fullWindowInputUsd) })
      : "",
    config.showCost && price !== null
      ? fill(config.costBadge, {
          band: priceBand(price.input, config),
          input: price.input,
          output: price.output,
        })
      : "",
    capabilitiesOf(entry, config, icons),
    config.showCost && entry.tiers !== undefined && entry.tiers.length > 0
      ? fill(config.tiersBadge, {
          count: String(entry.tiers.length),
          tiers: entry.tiers
            .map(({ id, multiplier }) => (multiplier === undefined ? id : `${id} ${multiplier}x`))
            .join("/"),
        })
      : "",
    config.showCost && entry.chosenTier !== undefined
      ? fill(config.tierBadge, { tier: entry.chosenTier })
      : "",
    config.showCost && entry.tierRefused !== undefined
      ? fill(config.tierRefusedBadge, { reason: entry.tierRefused })
      : "",
  ];
  return parts.filter((part) => part !== "");
}

/** Id of the sign-in group's last row while the group is cut short; it is not a provider. */
const SIGN_IN_MORE = "more";

/** The sign-in entries' ids carry the provider and the way in, since one host can offer two. */
export const signInId = (provider: ProviderEntry): string => `${provider.id}:${provider.flow}`;

/** Whether a model takes a reasoning level or a thinking switch the person can choose. */
export const takesReasoning = (entry: ModelEntry): boolean =>
  entry.efforts.length > 0 || entry.thinking.length > 0;

/** The provider as the picker names it: the short name `models.providerNames` gives, else its own label. */
export const providerName = (entry: ModelEntry, config: ModelsConfig): string =>
  config.providerNames[entry.provider] ?? entry.providerLabel;

/**
 * The picker's entries in display order: favourites, recent, every model (grouped by provider or
 * not, as set), the failures to list, and the providers that still need a sign-in.
 */
export function pickerSources(input: {
  readonly listing: Extract<ModelListing, { ok: true }>;
  readonly signedOut: readonly ProviderEntry[];
  readonly recent: readonly string[];
  readonly config: ModelsConfig;
  /** The roles each model (by key) is bound to. */
  readonly marks: Readonly<Record<string, readonly ModelRole[]>>;
  /** The roles the person bound, and the text of one that is not. */
  readonly roles: Readonly<Partial<Record<ModelRole, RoleBinding>>>;
  readonly unbound: string;
  readonly icons: CapabilityIcons;
  /** The saved presets and their words. */
  readonly presets: ModelPresetsConfig;
  /** The tier control of the model in use and its value, when that model's provider has one. */
  readonly tier?: { readonly control: TierControl; readonly value: string };
  /** The model in use when it takes tiers, and the tier chosen for it in `models.modelTiers`. */
  readonly modelTier?: { readonly entry: ModelEntry; readonly value: string | undefined };
}): PaletteSource[] {
  const { listing, signedOut, recent, config, marks, roles, unbound, icons, presets, tier } = input;
  const { modelTier } = input;
  const favourite = (entry: ModelEntry): boolean => isFavourite(entry, config);
  const item = (entry: ModelEntry, group?: string): PaletteItem => {
    const badges = badgesOf(
      entry,
      config,
      {
        current: entry.key === listing.current,
        favourite: favourite(entry),
        roles: marks[entry.key] ?? [],
      },
      icons,
    );
    // Favourites and Recent sit outside the provider groups, so each row names its provider.
    const label =
      group !== undefined ? entry.name : `${providerName(entry, config)}: ${entry.name}`;
    return {
      id: entry.key,
      testKey: `${entry.provider}/${entry.model}`,
      icon: "gem",
      current: entry.key === listing.current,
      label,
      ...(group === undefined ? {} : { group }),
      description: (badges.length > 0 ? badges : [config.noCapabilities]).join(
        config.badgeSeparator,
      ),
      keywords: `${entry.model} ${entry.provider} ${entry.providerLabel}`,
    };
  };
  const models = visibleModels(listing, config);
  const byKey = new Map(models.map((entry) => [entry.key, entry]));
  const recents = recent.slice(0, config.recentCount).flatMap((key) => byKey.get(key) ?? []);
  const sources: PaletteSource[] = [
    ...(tier === undefined
      ? []
      : [
          {
            id: "tier",
            rowPrefix: "model-tier",
            title: tier.control.label,
            items: [
              {
                id: tier.control.setting.id,
                icon: "bolt",
                label: `${tier.control.label}: ${tier.value}`,
                description: tier.control.setting.description,
                keywords: `tier fast speed priority ${tier.control.provider}`,
              },
            ],
          } satisfies PaletteSource,
        ]),
    ...(modelTier === undefined
      ? []
      : [
          {
            id: "modeltier",
            rowPrefix: "model-modeltier",
            title: "",
            items: [
              {
                id: modelTier.entry.key,
                icon: "bolt",
                label: fill(config.modelTierLabel, {
                  model: modelTier.entry.name,
                  tier: modelTier.value ?? config.modelTierNone,
                }),
                description: config.modelTierHint,
                keywords: `tier fast speed model ${modelTier.entry.model}`,
              },
            ],
          } satisfies PaletteSource,
        ]),
    {
      id: "favourites",
      rowPrefix: "model-row",
      title: config.groupFavourites,
      items: models.filter(favourite).map((entry) => item(entry)),
    },
    {
      id: "recent",
      rowPrefix: "model-row",
      title: config.groupRecent,
      items: recents.map((entry) => item(entry)),
    },
    {
      id: "models",
      rowPrefix: "model-row",
      title: config.groupModels,
      items: models.map((entry) =>
        item(
          entry,
          config.groupByProvider
            ? groupTitle(entry, listing, config, providerName(entry, config))
            : undefined,
        ),
      ),
    },
    failureSource(listing.failures, config),
    limitSource(listing, config),
    {
      id: "signin",
      rowPrefix: "provider-row",
      title: config.groupSignIn,
      items: signedOut.map((provider) => ({
        id: signInId(provider),
        icon: "user",
        label: fill(config.signInItem, { provider: provider.label }),
        keywords: provider.id,
      })),
    },
    {
      id: "presets",
      rowPrefix: "model-preset",
      title: presets.title,
      items: (query: string) => presetItems(presets, query),
    },
    {
      id: "roles",
      rowPrefix: "model-role",
      title: config.groupRoles,
      items: (Object.keys(ROLE_LABEL) as ModelRole[]).map((role) => ({
        id: role,
        icon: "mode",
        label: fill(config.roleEntry, {
          role: ROLE_LABEL[role],
          model: roles[role]?.label || unbound,
        }),
        keywords: `role roles assign ${ROLE_LABEL[role]} ${role}`,
      })),
    },
    {
      id: "presetkeep",
      rowPrefix: "model-preset",
      title: "",
      items: (query: string) => presetKeepItems(presets, query),
    },
  ];
  return sources.flatMap((source) => {
    const { items } = source;
    if (source.id === "presets" || source.id === "presetkeep") return [source];
    if (!Array.isArray(items) || items.length === 0) return [];
    // Twenty providers would bury the models: before anything is typed only the first few show.
    const cut = source.id === "signin" && items.length > config.signInRows;
    return [
      {
        ...source,
        items: (query: string) =>
          cut && query.trim() === ""
            ? [
                ...items.slice(0, config.signInRows),
                {
                  id: SIGN_IN_MORE,
                  icon: "user",
                  label: fill(config.signInMore, { count: items.length - config.signInRows }),
                  isDisabled: true,
                },
              ]
            : searchItems(items, query),
      },
    ];
  });
}

/** What choosing a reasoning entry means for the model's controls. */
export type LevelChoice =
  | { readonly kind: "default" }
  | { readonly kind: "effort"; readonly level: string }
  | { readonly kind: "thinking"; readonly mode: "on" | "off" };

export function levelSources(entry: ModelEntry, config: ModelsConfig): PaletteSource[] {
  const items: PaletteItem[] = [
    { id: "default", label: config.levelDefault },
    ...entry.efforts.map((level) => ({ id: `effort:${level}`, label: level })),
    ...entry.thinking.map((mode) => ({
      id: `thinking:${mode}`,
      label: mode === "on" ? config.thinkingOn : config.thinkingOff,
    })),
  ];
  return [{ id: "levels", rowPrefix: "level-row", title: entry.name, items }];
}

export function levelOf(id: string): LevelChoice {
  if (id.startsWith("effort:")) return { kind: "effort", level: id.slice("effort:".length) };
  if (id === "thinking:on" || id === "thinking:off") {
    return { kind: "thinking", mode: id === "thinking:on" ? "on" : "off" };
  }
  return { kind: "default" };
}

/** Where history goes for `entry`: provider, account and model as the user's template names them. */
export function destinationName(
  entry: ModelEntry,
  accounts: Readonly<Record<string, string>>,
  config: ModelsConfig,
): string {
  return fill(config.destinationName, {
    provider: providerName(entry, config),
    account: accounts[entry.credentialId] ?? entry.credentialId,
    model: entry.name,
  });
}

/** The tier `entry` moves to when stepped from `current`: each tier it takes, then none (undefined); a tier it does not take clears. */
export function nextModelTier(entry: ModelEntry, current: string | undefined): string | undefined {
  const steps = [undefined, ...(entry.tiers ?? []).map(({ id }) => id)];
  const at = steps.indexOf(current);
  return at < 0 ? undefined : steps[(at + 1) % steps.length];
}
