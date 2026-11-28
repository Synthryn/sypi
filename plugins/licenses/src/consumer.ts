import { join } from "node:path";
import type {
  PluginHostEffectSpec,
  PluginHostInstance,
  PluginHostJson,
  PluginHostMethodMap,
  PluginHostScope,
} from "sypi/sdk/host";
import { ECOSYSTEMS, type Configuration, type Ecosystem } from "./config.ts";
import { csv, FORMATS, json, notices, writeParts, type Format } from "./exports.ts";
import type { Host } from "./host.ts";
import type { Inventory } from "./inventory.ts";
import { panelChildren, type View } from "./panel.ts";
import { evaluate } from "./policy.ts";
import type { Publisher } from "./publish.ts";
import {
  ANY,
  countLicenses,
  ecosystemsPresent,
  filtered,
  STATUS_FILTERS,
  totals,
  type Filter,
  type StatusFilter,
} from "./report.ts";
import { plural, refusal, shape } from "./result.ts";

export const IDLE =
  "Use /licenses to check the licenses of the dependencies installed in this workspace.";

/** A problem the person can fix; it is shown, not raised. */
export class Refusal extends Error {}

/** What a session's panel shows; it outlives the runs that publish it. */
interface Session {
  filter: Filter;
  picked: number | undefined;
  notice: string;
}

interface Ask {
  ecosystem?: Ecosystem | "all";
  status?: StatusFilter;
  license?: string;
  query?: string;
  direct?: boolean;
  limit?: number;
  rescan?: boolean;
}

const FILE_OF: Readonly<Record<Format, "noticesFile" | "csvFile" | "jsonFile">> = {
  notices: "noticesFile",
  csv: "csvFile",
  json: "jsonFile",
};
const word = <T extends string>(options: readonly T[], value: string): value is T =>
  (options as readonly string[]).includes(value);

/** The tool, the /licenses command and its panel. */
export class Consumer {
  private readonly sessions = new Map<string, Session>();

  constructor(
    private readonly host: Host,
    private readonly inventory: Inventory,
    private readonly publisher: Publisher,
    private readonly workspace: string,
    private readonly now: () => number = Date.now,
  ) {}

  get instance(): PluginHostInstance {
    return this.host.instance;
  }

  private session(scope: PluginHostScope): Session {
    let found = this.sessions.get(scope.sessionId);
    if (!found) {
      found = { filter: { ...ANY, status: "offenders" }, picked: undefined, notice: "" };
      this.sessions.set(scope.sessionId, found);
    }
    return found;
  }

  private async judged(config: Configuration, fresh = false) {
    const scan = await this.inventory.get(config, fresh);
    return { scan, all: evaluate(scan.packages, config) };
  }

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    tool: string,
    input: PluginHostJson,
  ): Promise<PluginHostJson> {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (tool !== "licenses.report") throw new Error("Unknown handler");
    const config = await this.host.settings(occurrenceId, scope);
    if (!config.enabled)
      return refusal(
        "The licenses plugin is turned off in its settings.",
      ) as unknown as PluginHostJson;
    const ask = (input ?? {}) as Ask;
    const { scan, all } = await this.judged(config, ask.rescan === true);
    const filter: Filter = {
      ecosystem: ask.ecosystem ?? "all",
      status: ask.status ?? "all",
      license: ask.license ?? "",
      query: ask.query ?? "",
      direct: ask.direct === true,
    };
    return shape(all, scan, filter, config, ask.limit ?? config.limit) as unknown as PluginHostJson;
  }

  private async view(config: Configuration, session: Session, fresh = false): Promise<View> {
    const { scan, all } = await this.judged(config, fresh);
    const { filter } = session;
    const notes = scan.notes.join("\n");
    return {
      notice: [session.notice, notes].filter(Boolean).join("\n"),
      filter,
      totals: totals(all),
      present: ecosystemsPresent(all),
      counts: countLicenses(filtered(all, { ...ANY, ecosystem: filter.ecosystem })),
      rows: filtered(all, filter),
      picked: session.picked,
    };
  }

  private async show(
    occurrenceId: string,
    scope: PluginHostScope,
    config: Configuration,
    fresh = false,
  ) {
    const session = this.session(scope);
    const view = config.enabled
      ? await this.view(config, session, fresh)
      : ({
          notice: "The licenses plugin is turned off in its settings.",
          filter: session.filter,
          totals: totals([]),
          present: [],
          counts: [],
          rows: [],
          picked: undefined,
        } satisfies View);
    await this.publisher.panel(
      occurrenceId,
      scope,
      panelChildren(view, config, this.publisher.drawn),
      view.notice === "" ? IDLE : view.notice,
    );
  }

  /** Writes one export through approved diffs; the message says what happened. */
  private async write(
    occurrenceId: string,
    config: Configuration,
    format: Format,
  ): Promise<string> {
    const { all } = await this.judged(config);
    if (all.length === 0) throw new Refusal("There are no packages to write.");
    const packed =
      format === "notices"
        ? await notices(all, config)
        : format === "csv"
          ? csv(all, config)
          : json(all, config, new Date(this.now()));
    const file = config[FILE_OF[format]];
    const done = await writeParts(join(this.workspace, file), packed.parts, (spec) =>
      this.host.effect(occurrenceId, spec as unknown as PluginHostEffectSpec),
    );
    if (done.note !== "") return `${file}: ${done.note}`;
    return `${file} written in ${plural(done.written, "approved change")}.${packed.omitted > 0 ? ` ${packed.omitted} entries did not fit: raise exportParts.` : ""}`;
  }

  /** `/licenses [ecosystem] [status] [text]` filters the panel; `/licenses export notices|csv|json` writes a file. */
  async command(occurrenceId: string, scope: PluginHostScope, argument: unknown) {
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    if (
      argument !== undefined &&
      argument !== null &&
      (typeof argument !== "string" || argument.length > 200)
    )
      throw new Error(
        "Use /licenses [npm|python|cargo|go] [offenders|denied|unknown|copyleft|all] [text] or /licenses export notices|csv|json",
      );
    const words = (typeof argument === "string" ? argument.trim() : "")
      .split(/\s+/u)
      .filter(Boolean);
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    session.picked = undefined;
    const [first = "", second = ""] = words;
    try {
      if (first === "export") {
        if (!config.enabled)
          throw new Refusal("The licenses plugin is turned off in its settings.");
        if (!word(FORMATS, second)) throw new Refusal(`Export one of: ${FORMATS.join(", ")}.`);
        session.notice = await this.write(occurrenceId, config, second);
      } else {
        let ecosystem: Filter["ecosystem"] = "all";
        let status: StatusFilter = "offenders";
        const rest: string[] = [];
        for (const item of words)
          if (word(ECOSYSTEMS, item)) ecosystem = item;
          else if (word(STATUS_FILTERS, item)) status = item;
          else rest.push(item);
        session.filter = { ...ANY, ecosystem, status, query: rest.join(" ") };
      }
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      session.notice = error.message;
    }
    await this.show(occurrenceId, scope, config, first !== "export");
    return { status: "shown" };
  }

  /** A press in the panel. */
  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]) {
    const { occurrenceId, scope, nodeId, value } = params;
    if (scope.profileId !== this.instance.profileId) throw new Error("Profile mismatch");
    const config = await this.host.settings(occurrenceId, scope);
    const session = this.session(scope);
    session.notice = "";
    const colon = nodeId.indexOf(":");
    const verb = colon < 0 ? nodeId : nodeId.slice(0, colon);
    const rest = colon < 0 ? "" : nodeId.slice(colon + 1);
    let fresh = false;
    try {
      if (value.kind !== "press") session.notice = "Not changed: that action is not supported.";
      else if (verb === "refresh") fresh = true;
      else if (verb === "eco" && (rest === "all" || word(ECOSYSTEMS, rest)))
        session.filter = { ...session.filter, ecosystem: rest };
      else if (verb === "status" && word(STATUS_FILTERS, rest))
        session.filter = { ...session.filter, status: rest };
      else if (verb === "license") session.filter = { ...session.filter, license: rest };
      else if (verb === "pick") session.picked = Number(rest);
      else if (verb === "export" && word(FORMATS, rest))
        session.notice = await this.write(occurrenceId, config, rest);
      else if (nodeId.startsWith("client:"))
        session.notice =
          "Your client does not run package buttons for the message: turn on Plugins > Buttons that fill the message.";
      else session.notice = "That action is no longer available.";
      if (verb !== "pick" && verb !== "export") session.picked = undefined;
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      session.notice = error.message;
    }
    await this.show(occurrenceId, scope, config, fresh);
    return { status: (session.notice || "ok").slice(0, 256) };
  }
}
