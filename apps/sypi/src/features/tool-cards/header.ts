import { taskLine } from "../../../../../packages/protocol/src/child-work-contract.ts";
import { isRecord } from "../../../../../packages/protocol/src/value-guards.ts";
import type { CardTask } from "../subagents/strip.tsx";
import { rowStart } from "../../ui/long-text.ts";
import { showHidden } from "../../../../../packages/runtime/src/redaction/hidden-text.ts";
import type { ToolKind } from "../../config/domains/tools.ts";
import type { SypiConfig } from "../../config/schema.ts";
import { maskForDisplay } from "../../redaction.ts";
import { waitSummary } from "./call-model.ts";
import { diffOf, linesOf, str, summarize, type Call } from "./model.ts";
import { displayNameOf, toolNaming, type PluginNaming } from "./plugin-names.ts";
import { batchSize, delegatedLabels, pluginText, pluginTitle } from "./plugin-text.ts";

/** Added and removed line counts shown on edit/write headers. */
interface DiffStats {
  readonly added: number;
  readonly removed: number;
}

/** Counts added/removed lines for `edit` and `write` calls so headers can show `+N -M` chips. */
function diffStats(kind: ToolKind, parsed: Call, output: string): DiffStats | undefined {
  if (kind === "edit") {
    const raw = diffOf(parsed, output);
    let added = 0;
    let removed = 0;
    for (const line of linesOf(raw)) {
      if (line.startsWith("+") && !line.startsWith("+++")) added += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) removed += 1;
    }
    return added > 0 || removed > 0 ? { added, removed } : undefined;
  }
  if (kind === "write") {
    const content = str(parsed.args, "content", "text");
    if (content === "") return undefined;
    const added = linesOf(content).length;
    return added > 0 ? { added, removed: 0 } : undefined;
  }
  return undefined;
}

/** What a tool call's header says, shared by the full card and the zen line. */
export interface CallHeader {
  readonly heading: string;
  /** The masked one-line summary of the arguments (or, for a failed package tool, of the reason). */
  readonly summary: string;
  /** Who ran it, when a provider that acts by itself did. */
  readonly ranBy: string;
  /** Present for a package's parallel call: how many tasks it holds. */
  readonly batch: number | undefined;
  readonly labels: readonly string[];
  /** The tasks a parallel call was given, as its rows name them. */
  readonly tasks: readonly CardTask[];
  /** A package's own tool (not a built-in kind). */
  readonly packaged: boolean;
  readonly failedPackage: boolean;
  /** Inline `+N -M` counts for edit and write calls. */
  readonly stats: DiffStats | undefined;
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
  const given: unknown = tool === undefined ? undefined : parsed.args["tasks"];
  const list: readonly unknown[] = Array.isArray(given) ? given : [];
  const batch = batchSize(named.rest) ?? [labels.length, list.length].find((count) => count > 1);
  const tasks = list.flatMap((item): CardTask[] =>
    isRecord(item) && typeof item["task"] === "string"
      ? [
          {
            role: typeof item["role"] === "string" ? item["role"] : "",
            line: maskForDisplay(taskLine(item["task"]), config),
          },
        ]
      : [],
  );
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
  const summary = rowStart(
    showHidden(
      maskForDisplay(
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
      ),
    ),
  );
  // The agent of a provider that acts by itself says so on the card of what it did.
  const agent = parsed.args["executedBy"];
  const ranBy = typeof agent === "string" && agent !== "" ? t.ranBy.replace("{agent}", agent) : "";
  return {
    heading: showHidden(heading),
    summary,
    ranBy,
    batch,
    labels,
    tasks,
    packaged: tool !== undefined,
    failedPackage,
    stats: diffStats(kind, parsed, call.output),
  };
}
