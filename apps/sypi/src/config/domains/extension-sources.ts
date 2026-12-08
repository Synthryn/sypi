import {
  intSetting,
  objectSetting,
  sensitive,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const ui = (label: string) => ({ tab: "Extensions", group: "Catalog sources", label });

/** The sources the person added: the https address of each index document, in the order added. */
export const extensionSourceList = sensitive(
  objectSetting<readonly string[]>({
    id: "extensionSources.list",
    default: [],
    description:
      "Catalog sources you added in the extension manager: the https address of each community index (a JSON document). Add and remove them there; every source is reviewed before it is kept, and a listed package still goes through the normal package review.",
    ui: ui("Sources"),
    parse(value) {
      if (!Array.isArray(value) || value.length > 32)
        return { error: "must be a list of at most 32 https addresses" };
      const urls: string[] = [];
      for (const item of value) {
        if (typeof item !== "string" || !/^https:\/\/[^\s]{1,2000}$/u.test(item))
          return { error: "each source must be an https address" };
        urls.push(item);
      }
      return { value: urls };
    },
  }),
);

/** Where `owner/repo` is read: `{owner}` and `{repo}` are replaced. */
const shorthand = textSetting({
  id: "extensionSources.shorthand",
  default: "https://raw.githubusercontent.com/{owner}/{repo}/HEAD/index.json",
  description:
    "Address an `owner/repo` source stands for; {owner} and {repo} are replaced. Must be an https address.",
  ui: ui("owner/repo address"),
  pattern: /^https:\/\/[^\s]*\{owner\}[^\s]*\{repo\}[^\s]*$/u,
  expect: "an https address with {owner} and {repo}",
});

const shown = intSetting({
  id: "extensionSources.shown",
  default: 12,
  min: 1,
  max: 100,
  description: "Packages of a catalog source listed in its review before 'and N more'.",
  ui: ui("Packages listed"),
});

const labels = labelSettings("extensionSources", "Extensions", "Catalog sources", {
  heading: ["Heading", "Catalog sources", "Heading of the catalog sources part of the manager."],
  placeholder: [
    "Field hint",
    "owner/repo or https://…/index.json",
    "Hint in the field where a catalog source is typed.",
  ],
  reviewLabel: [
    "Review button",
    "Review source",
    "Button that fetches a typed source to review it.",
  ],
  addLabel: ["Add button", "Add source", "Button that keeps a reviewed source."],
  cancelLabel: ["Cancel button", "Cancel", "Button that drops a source under review."],
  browseLabel: ["Browse button", "Browse", "Button that lists the packages a kept source offers."],
  removeLabel: ["Remove button", "Remove", "Button that forgets a kept source."],
  empty: ["Empty text", "No sources added.", "Shown while no catalog source was added."],
  fetching: [
    "Fetching text",
    "Fetching {url}…",
    "Shown while a source is fetched; {url} is its address.",
  ],
  summary: [
    "Review summary",
    "{url} lists {count} packages (index revision {revision}). Entries are community and unsigned; adding the source installs nothing.",
    "Review text; {url}, {count} and {revision} are filled in.",
  ],
  entry: [
    "Package line",
    "{id} {version} (community, unsigned): {description}",
    "A package a source lists; {id}, {version} and {description} are filled in.",
  ],
  archive: [
    "Archive line",
    "Archive: {url}",
    "Where a listed package's archive lives; get it yourself and review it as a local package. {url} is the address.",
  ],
  more: [
    "More text",
    "and {count} more",
    "Shown when a source lists more packages than fit; {count} is the rest.",
  ],
  added: [
    "Added text",
    "Added source {url}",
    "Shown after a source was kept; {url} is its address.",
  ],
});

export const EXTENSION_SOURCES_SETTINGS = [
  extensionSourceList,
  shorthand,
  shown,
  ...labels.list,
] as const;

export function extensionSourcesConfig(get: <T>(definition: SettingDefinition<T>) => T) {
  return {
    ...labels.read(get),
    list: get(extensionSourceList),
    shown: get(shown),
    shorthand: get(shorthand),
  };
}
export type ExtensionSourcesConfig = ReturnType<typeof extensionSourcesConfig>;
