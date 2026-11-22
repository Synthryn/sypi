import { boolSetting, intSetting, type SettingDefinition } from "../registry.ts";
import { textTable, textValues, type TextValues } from "../text-table.ts";

const ui = (group: string, label: string) => ({ tab: "Interface", group, label });

const harAttachOnPaste = boolSetting({
  id: "har.attachOnPaste",
  default: true,
  description:
    "A pasted or dropped path to a .har file attaches it as a HAR capture the model can query, instead of inserting the path.",
  ui: ui("HAR captures", "Attach pasted paths"),
});
const harMaxEntries = intSetting({
  id: "har.maxEntries",
  default: 20,
  min: 1,
  max: 500,
  description: "Most entries a HAR card lists before it offers to show the rest.",
  ui: ui("HAR captures", "Entries per card"),
});
const harMaxPerPrompt = intSetting({
  id: "har.maxPerPrompt",
  default: 4,
  min: 1,
  max: 16,
  description: "Most HAR files attached to one prompt.",
  ui: ui("HAR captures", "Files per prompt"),
});

export const HAR_TEXT = textTable(
  "har",
  { tab: "Text", group: "HAR captures" },
  {
    chip: ["{name} (HAR)", "Chip label", "Label of an attached HAR file's chip; {name}."],
    chipRemove: ["x", "Chip remove", "Button on a chip that detaches the HAR file."],
    outside: [
      "{path} is not inside the workspace, so the runtime cannot read it as a HAR capture.",
      "Outside the workspace",
      "Shown when a pasted HAR path is outside the working directory; {path}.",
    ],
    tooMany: [
      "At most {count} HAR files go with one prompt.",
      "Too many",
      "Shown when more HAR files are attached than allowed; {count}.",
    ],
    line: [
      "{method} {status} {url} {ms}ms",
      "Entry line",
      "One listed request; {index}, {method}, {status}, {url}, {mime}, {ms}.",
    ],
    summary: [
      "{matched} of {total} requests",
      "List summary",
      "Heading of a listed result; {matched}, {total} and {source}.",
    ],
    timings: [
      "{matched} requests, {total} ms in all, median {p50} ms, p95 {p95} ms, slowest {max} ms",
      "Timings summary",
      "The timings of a HAR card; {matched}, {total}, {p50}, {p95}, {max}.",
    ],
    empty: ["No request matches.", "No match", "Shown when a HAR query matched nothing."],
    more: ["{n} more requests", "More button", "Shows the entries the card holds back; {n}."],
    entry: [
      "{method} {url} -> {status}",
      "Entry heading",
      "Heading of one request read in full; {method}, {url}, {status}.",
    ],
    requestLabel: ["request", "Request label", "Heading of a request's headers and body."],
    responseLabel: ["response", "Response label", "Heading of a response's headers and body."],
    failed: ["{reason}", "Failure", "Shown when the HAR tool refused a call; {reason}."],
  },
);

export const HAR_SETTINGS = [
  harAttachOnPaste,
  harMaxEntries,
  harMaxPerPrompt,
  ...Object.values(HAR_TEXT),
];

export interface HarConfig extends TextValues<typeof HAR_TEXT> {
  readonly attachOnPaste: boolean;
  readonly maxEntries: number;
  readonly maxPerPrompt: number;
}

export function harConfig(get: <T>(definition: SettingDefinition<T>) => T): HarConfig {
  return {
    ...textValues(HAR_TEXT, get),
    attachOnPaste: get(harAttachOnPaste),
    maxEntries: get(harMaxEntries),
    maxPerPrompt: get(harMaxPerPrompt),
  };
}
