import { useEffect, useState, type ReactElement } from "react";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import {
  Button,
  Chip,
  Disclosure,
  List,
  ListItem,
  SearchField,
  gap,
  gapY,
} from "../../ui/index.ts";
import { capabilitiesForPlugins } from "./capabilities.ts";
import { CapabilityList } from "./capability-list.tsx";
import type { Bundles } from "./bundles.ts";
import { BundleGrid } from "./bundle-views.tsx";

/**
 * Live "What they may do" capability preview pane for chosen bundles (or the currently focused
 * bundle when none is chosen yet). Always renders plain-language descriptions with zero raw keys.
 */
export function BundleCapabilityPane({
  bundles,
  compact = false,
}: {
  readonly bundles: Bundles;
  readonly compact?: boolean;
}): ReactElement {
  const { theme } = useEnvironment();
  const state = useStore(bundles.state, (s) => s);
  const chosenBundles = state.bundles.filter((b) => state.chosen.includes(b.id));
  const hasSelection = chosenBundles.length > 0 || state.custom.length > 0;
  const focused = state.bundles[state.cursor];

  const pluginIds = hasSelection
    ? [...new Set([...chosenBundles.flatMap((b) => b.plugins), ...state.custom])]
    : focused !== undefined
      ? focused.plugins
      : [];

  const { config } = useEnvironment();
  const wanted = pluginIds.join("\n");
  useEffect(() => {
    void bundles.learn(wanted === "" ? [] : wanted.split("\n"));
  }, [bundles, wanted]);
  const capabilities = capabilitiesForPlugins(
    pluginIds,
    state.knownCapabilities,
    state.unreadable,
    config.extensions,
  );
  const heading = hasSelection
    ? `Selected: ${pluginIds.length} ${pluginIds.length === 1 ? "plugin" : "plugins"}`
    : focused !== undefined
      ? `${focused.title}: ${focused.plugins.length} ${focused.plugins.length === 1 ? "plugin" : "plugins"}`
      : "Pick a bundle";

  return (
    <div
      data-testid="bundle-capability-pane"
      className={`flex flex-col min-w-0 ${gapY(compact ? 0 : 1)}`}
    >
      <span className={`${theme.typography.strong} text-ink truncate`}>{heading}</span>
      {hasSelection && pluginIds.length > 0 && (
        <div className={`flex flex-row flex-wrap ${gap(1)}`}>
          {pluginIds.map((id) => (
            <Chip key={id} text={id} />
          ))}
        </div>
      )}
      <span className={`${theme.typography.strong} text-ink`}>What they may do</span>
      {pluginIds.length === 0 ? (
        <span className="text-subtle break-words">
          Pick a bundle or individual plugins to see what they may do.
        </span>
      ) : (
        <CapabilityList
          capabilities={capabilities}
          compact={compact}
          testId="bundle-capabilities-list"
        />
      )}
    </div>
  );
}

/** Optional custom plugin selector allowing individual catalog plugins alongside preset bundles. */
export function CustomPluginPicker({
  bundles,
}: {
  readonly bundles: Bundles;
}): ReactElement | null {
  const { config } = useEnvironment();
  const state = useStore(bundles.state, (s) => s);
  const [query, setQuery] = useState("");
  const available = state.offers.filter((offer) => !state.installed.includes(offer.id));
  if (available.length === 0) return null;

  const needle = query.trim().toLowerCase();
  const matches = available.filter((offer) =>
    needle === "" ? true : `${offer.id} ${offer.description}`.toLowerCase().includes(needle),
  );
  const badge =
    state.custom.length > 0 ? <Chip tone="accent" text={`${state.custom.length} picked`} /> : null;

  return (
    <Disclosure testId="bundle-custom-picker" title="Custom selection" badge={badge}>
      <div className={`flex flex-col ${gapY(1)}`}>
        <div className={`flex flex-row items-center ${gap(1)}`}>
          <div className="flex-1 min-w-0">
            <SearchField
              testId="bundle-custom-search"
              label="Search plugins"
              placeholder={`Search ${available.length} plugins`}
              value={query}
              onChange={setQuery}
            />
          </div>
          {state.custom.length > 0 && (
            <Button
              testId="bundle-custom-clear"
              variant="quiet"
              size="compact"
              label="Clear"
              onPress={bundles.clearCustom}
            />
          )}
        </div>
        {matches.length === 0 ? (
          <span className="text-subtle">No plugins match “{query}”.</span>
        ) : (
          <List label="Custom plugins">
            {matches.map((offer) => {
              const picked = state.custom.includes(offer.id);
              const marker = picked
                ? (config.onboarding.text["optionOn"] ?? "●")
                : (config.onboarding.text["optionOff"] ?? "○");
              return (
                <ListItem
                  key={offer.id}
                  testId={`bundle-custom-option-${offer.id}`}
                  selected={picked}
                  title={`${marker} ${offer.id}`}
                  sub={offer.description}
                  onPress={() => bundles.toggleCustom(offer.id)}
                />
              );
            })}
          </List>
        )}
      </div>
    </Disclosure>
  );
}

/** Two-pane bundle browser: preset cards + custom selection on the left, live capability preview on the right. */
export function BundleWorkspace({
  bundles,
  available,
  focus = false,
  removable = false,
  compact = false,
  keyed = false,
}: {
  readonly bundles: Bundles;
  readonly available: number;
  readonly focus?: boolean;
  readonly removable?: boolean;
  readonly compact?: boolean;
  readonly keyed?: boolean;
}): ReactElement {
  const { config } = useEnvironment();
  const labels = config.extensions;
  const twoPane = available >= labels.bundleSplitColumns;
  // The preview and its two cells of gutter come off the cards.
  const gridWidth = twoPane
    ? Math.max(labels.bundleGridMinWidth, available - labels.bundlePreviewWidth - 2)
    : available;
  const left = (
    <div className="flex flex-col flex-1 min-w-0 gap-1">
      <BundleGrid
        bundles={bundles}
        available={gridWidth}
        focus={focus}
        removable={removable}
        compact={compact}
        keyed={keyed}
      />
      <CustomPluginPicker bundles={bundles} />
    </div>
  );
  if (!twoPane) {
    return (
      <div className="flex flex-col gap-1">
        {left}
        <div className="border-t border-hair pt-1">
          <BundleCapabilityPane bundles={bundles} compact />
        </div>
      </div>
    );
  }
  return (
    <div className="flex flex-row items-start gap-2">
      {left}
      <div
        className="shrink-0 border-l border-hair pl-2"
        style={{ width: `${labels.bundlePreviewWidth}ch` }}
      >
        <BundleCapabilityPane bundles={bundles} compact={compact} />
      </div>
    </div>
  );
}
