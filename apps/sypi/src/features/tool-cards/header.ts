import type { ToolKind } from "../../config/domains/tools.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { maskForDisplay } from "../../redaction.ts";
import { waitSummary } from "./call-model.ts";
import { summarize, type Call } from "./model.ts";
import { displayNameOf, toolNaming, type PluginNaming } from "./plugin-names.ts";
import { batchSize, delegatedLabels, pluginText, pluginTitle } from "./plugin-text.ts";

/** What a tool call's header says, shared by the full card and the minimal line. */
export interface CallHeader {
  readonly heading: string;
  /** The masked one-line summary of the arguments (or, for a failed package tool, of the reason). */
  readonly summary: string;
  /** Who ran it, when a provider that acts by itself did. */
  readonly ranBy: string;
  /** Present for a package's parallel call: how many tasks it holds. */
  readonly batch: number | undefined;
  readonly labels: readonly string[];
  /** A package's own tool (not a built-in kind). */
  readonly packaged: boolean;
  readonly failedPackage: boolean;
}

export function callHeader(
  call: { readonly name: string; readonly output: string; readonly status: string },
  kind: ToolKind,
  parsed: Call,
  names: Readonly<Record<string, PluginNaming>>,
  config: SypiConfig,
): CallHeader {
  const t = config.tools;
  const named = pluginTitle(parsed.text);
  const labels = delegatedLabels(call.output);
  const tool = kind === "other" ? toolNaming(names, call.name) : undefined;
  // A package's parallel call: its progress line, its settled result's headers, or the tasks it was given.
  const tasks =
    tool !== undefined && Array.isArray(parsed.args["tasks"]) ? parsed.args["tasks"].length : 0;
  const batch = batchSize(named.rest) ?? [labels.length, tasks].find((count) => count > 1);
  // The browser package's calls draw as the built-in web card but are named like any other package's tool.
  const titled = kind === "web" ? toolNaming(names, call.name) : tool;
  const heading =
    kind === "plugin" && t.pluginNamed && named.pkg !== ""
      ? displayNameOf(names, named.pkg)
      : titled !== undefined && t.pluginToolTitle !== ""
        ? t.pluginToolTitle.replace("{package}", titled.package).replace("{tool}", titled.tool)
        : t.titles[kind] === ""
          ? call.name
          : t.titles[kind];
  const pluginSummary = (t.pluginNamed ? pluginText(named.rest, t) : pluginText(parsed.text, t))
    .text;
  // A failed package tool says why in one line; its raw id and arguments sit behind a button.
  const failedPackage = tool !== undefined && call.status === "failed";
  const summary = maskForDisplay(
    kind === "wait"
      ? waitSummary(call.output, t)
      : kind === "plugin"
        ? pluginSummary
        : failedPackage
          ? (pluginText(call.output, t)
              .text.split("\n")
              .find((line) => line.trim() !== "") ?? "")
          : summarize(kind, parsed, t.summaryKeys),
    config,
  );
  // The agent of a provider that acts by itself says so on the card of what it did.
  const agent = parsed.args["executedBy"];
  const ranBy = typeof agent === "string" && agent !== "" ? t.ranBy.replace("{agent}", agent) : "";
  return {
    heading,
    summary,
    ranBy,
    batch,
    labels,
    packaged: tool !== undefined,
    failedPackage,
  };
}
