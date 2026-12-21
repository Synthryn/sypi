import type { PluginHostJson } from "@synthryn/sypi/sdk/host";
import type { Configuration } from "./config.ts";
import type { Level } from "./cvss.ts";
import { Refusal } from "./jobs.ts";
import { OsvError } from "./osv.ts";
import type { View } from "./panel.ts";
import type { Effect } from "./registry.ts";
import { argumentsOf } from "./tools.ts";
import { FLOORS, vulnPage } from "./vuln-panel.ts";
import { linkOf, VulnLookup, vulnResult } from "./vulns.ts";

/** What the vulnerability side of the panel and `vulns_check` do; the lookups are cached per lockfile digest. */
export class VulnSide {
  private readonly lookup: VulnLookup;

  constructor(workspace: string) {
    this.lookup = new VulnLookup(workspace);
  }

  /** Looks up (or reuses) the report for the panel; a failure is kept in the view and drawn there. */
  async refresh(
    effect: Effect,
    config: Configuration,
    view: View,
    force = false,
    signal?: AbortSignal,
  ): Promise<void> {
    try {
      view.report = await this.lookup.lookup(effect, config, force, signal);
      view.error = "";
    } catch (error) {
      view.report = undefined;
      view.error =
        error instanceof OsvError
          ? error.message
          : `The lookup failed: ${String(error).slice(0, 300)}`;
    }
  }

  /** A press, choice or typed filter in the vulnerability view; answers the notice to draw. */
  async action(
    effect: Effect,
    config: Configuration,
    view: View,
    nodeId: string,
    value: { readonly kind: string; readonly optionId?: string; readonly text?: string },
  ): Promise<string> {
    if (value.kind === "choice" && nodeId === "minsev") {
      const floor = FLOORS.find(([id]) => id === value.optionId)?.[0];
      if (floor) view.floor = floor;
      view.offset = 0;
    } else if (value.kind === "input" && nodeId === "filter") {
      view.filter = (value.text ?? "").trim().slice(0, 128);
      view.offset = 0;
    } else if (value.kind !== "press") return "Not changed: that action is not supported.";
    else if (nodeId === "mode:vulns" || nodeId === "refresh") {
      view.mode = "vulns";
      view.offset = 0;
      await this.refresh(effect, config, view, nodeId === "refresh");
    } else if (nodeId === "next") view.offset += vulnPage(config.rowsShown);
    else if (nodeId === "prev") view.offset = Math.max(0, view.offset - vulnPage(config.rowsShown));
    else if (nodeId.startsWith("open:")) {
      // The address is rebuilt from an id the report holds, never taken from the node.
      const id = nodeId.slice(nodeId.lastIndexOf("|") + 1);
      if (!view.report?.hits.some((hit) => hit.findings.some((finding) => finding.id === id)))
        return "That advisory is no longer listed.";
      try {
        await effect({ kind: "url.open", url: linkOf(id) }, 5000);
        return `Opened ${id} in your browser.`;
      } catch (error) {
        return `Not opened: ${String(error).slice(0, 200)}`;
      }
    } else return "That action is no longer available.";
    return "";
  }

  /** The `vulns_check` tool: the report as a compact table, or why there is none. */
  async check(
    effect: Effect,
    config: Configuration,
    input: PluginHostJson,
    signal?: AbortSignal,
  ): Promise<PluginHostJson> {
    const args = argumentsOf(input, ["severity", "filter", "refresh", "limit"]);
    const floor = args["severity"] ?? "low";
    if (typeof floor !== "string" || !FLOORS.some(([id]) => id === floor))
      throw new Refusal(`severity must be one of ${FLOORS.map(([id]) => id).join(", ")}`);
    const filter = args["filter"] ?? "";
    if (typeof filter !== "string" || filter.length > 120) throw new Refusal("Invalid filter");
    const limit = args["limit"] ?? config.toolRows;
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1 || limit > 200)
      throw new Refusal("limit must be a whole number from 1 to 200");
    if (args["refresh"] !== undefined && typeof args["refresh"] !== "boolean")
      throw new Refusal("refresh must be true or false");
    try {
      const report = await this.lookup.lookup(effect, config, args["refresh"] === true, signal);
      return vulnResult(report, floor as Level, Math.min(limit, config.toolRows), filter);
    } catch (error) {
      // A failed call reaches the model only as "denied"; the reason travels in an ordinary result.
      const why =
        error instanceof OsvError
          ? error.message
          : `The lookup failed: ${String(error).slice(0, 300)}`;
      return {
        type: "vulnerabilities",
        summary: why,
        checked: 0,
        count: 0,
        columns: [],
        rows: [],
        notes: [],
        truncated: false,
      };
    }
  }
}
