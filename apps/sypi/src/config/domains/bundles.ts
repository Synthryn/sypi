import { intSetting, type SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const icon = (label: string, glyph: string) =>
  [label, glyph, "Glyph on the card of a bundle that uses this icon."] as const;
// Icon names the shipped bundles use; each glyph is also an icon-pack key. None may be a glyph a font
// draws as a colour emoji (the cloud, U+2601, came out white on a light theme's tile).
const icons = {
  bundleIconCode: icon("Coding icon", "\u03bb"),
  bundleIconAgent: icon("Agent icon", "\u2726"),
  bundleIconWeb: icon("Web icon", "\u25cd"),
  bundleIconCloud: icon("Cloud icon", "\u2394"),
  bundleIconData: icon("Data icon", "\u25a4"),
  bundleIconDocs: icon("Docs icon", "\u270e"),
  bundleIconGit: icon("Git icon", "\u2387"),
  bundleIconAssistant: icon("Assistant icon", "\u263e"),
  bundleIconOncall: icon("On-call icon", "\u260e"),
  bundleIconTeam: icon("Team icon", "\u263a"),
  bundleIconMinimal: icon("Minimal icon", "\u25c7"),
  bundleIconDefault: icon("Other bundle icon", "\u25a3"),
};

const labels = labelSettings("onboarding", "Interface", "Plugin bundles", {
  ...icons,
  bundlesTitle: ["Bundles title", "Quick-start bundles", "Heading of the bundles step."],
  bundlesBody: [
    "Bundles text",
    "Tap the kinds of work you do. You review every plugin before anything installs.",
    "Body of the bundles step.",
  ],
  bundlesLoading: ["Bundles loading text", "Loading bundles", "Shown while the bundles are read."],
  bundlesNone: [
    "No bundles text",
    "No bundles are available in this build.",
    "Shown when the catalog lists no bundles.",
  ],
  bundlesTab: ["Bundles tab", "Bundles", "Tab of the extension manager that lists bundles."],
  extensionsTab: [
    "Extensions tab",
    "Extensions",
    "Tab of the extension manager that lists plugins.",
  ],
  bundleCount: ["Bundle size text", "{count} plugins", "Under a bundle; {count} is its plugins."],
  bundleInstalled: ["Bundle installed badge", "Installed", "Badge of a bundle fully installed."],
  bundlePartial: [
    "Bundle partial badge",
    "{done} of {total} installed",
    "Badge of a bundle partly installed.",
  ],
  bundleReview: [
    "Bundle review button",
    "Review {count} plugins",
    "Opens the combined review; {count} is the plugins that would install.",
  ],
  bundleReviewTitle: [
    "Bundle review title",
    "Review {count} plugins",
    "Heading of the combined review; {count} is the plugins listed.",
  ],
  bundleReviewNote: [
    "Bundle review note",
    "Each plugin is listed with everything it can do. Nothing installs until you approve.",
    "Under the heading of the combined review.",
  ],
  bundleInstallAll: [
    "Bundle install button",
    "Install {count} plugins",
    "Installs every reviewed plugin; {count} is how many.",
  ],
  bundleBack: ["Bundle cancel button", "Back", "Closes the combined review without installing."],
  bundleRemove: ["Bundle remove button", "Remove", "Removes the plugins of an installed bundle."],
  bundleRemoveQuestion: [
    "Bundle remove question",
    "Remove the {title} bundle? Plugins another installed bundle needs stay.",
    "Asked before a bundle's plugins are removed; {title} names the bundle.",
  ],
  bundleRemoveYes: ["Bundle remove confirm", "Remove bundle", "Confirms removing a bundle."],
  bundleInstalledNotice: [
    "Bundle installed text",
    "Installed {done} of {total} plugins",
    "Shown after installing; {done} and {total} are plugin counts.",
  ],
  bundleRemovedNotice: [
    "Bundle removed text",
    "Removed {done} of {total} plugins",
    "Shown after removing; {done} and {total} are plugin counts.",
  ],
  bundleFailedHeading: [
    "Bundle failure heading",
    "These did not complete",
    "Heading of the plugins that failed to review, install or remove.",
  ],
  bundleFailedLine: [
    "Bundle failure line",
    "{id}: {reason}",
    "One failed plugin; {id} and {reason} come from the runtime.",
  ],
  bundleNothing: [
    "Bundle nothing text",
    "Everything in the chosen bundles is already installed.",
    "Shown when the chosen bundles add no new plugin.",
  ],
  bundleContinue: [
    "Bundle continue button",
    "Continue",
    "Leaves the bundles step after an install.",
  ],
});

export const onboardingBundleWide = intSetting({
  id: "onboarding.bundleWideFrom",
  default: 80,
  min: 20,
  max: 400,
  description: "Bundle cards sit in two columns when the card is at least this many columns wide.",
  ui: { tab: "Interface", group: "Plugin bundles", label: "Two-column bundles from" },
});

export const onboardingBundleCompact = intSetting({
  id: "onboarding.bundleCompactBelow",
  default: 32,
  min: 0,
  max: 400,
  description: "Bundle cards shrink to one row each when the screen is fewer rows tall than this.",
  ui: { tab: "Interface", group: "Plugin bundles", label: "Compact bundles below rows" },
});

export const BUNDLE_SETTINGS = [
  ...labels.list,
  onboardingBundleWide,
  onboardingBundleCompact,
] as const;
export const bundleText = (get: <T>(definition: SettingDefinition<T>) => T) => labels.read(get);
