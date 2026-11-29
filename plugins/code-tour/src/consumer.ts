import type { PluginHostJson, PluginHostMethodMap, PluginHostScope } from "sypi/sdk/host";
import { COMMAND, WRITE_TOOL } from "./declarations.ts";
import { TourError, type Host } from "./host.ts";
import { saveTour, type Panel } from "./session.ts";
import { checkStep, idOf, parseTour } from "./tour.ts";

type Json = PluginHostJson;
const clip = (value: string, max: number) =>
  value.length > max ? `${value.slice(0, max - 1)}…` : value;

const KEYS = ["id", "title", "description", "steps", "replace"];

/** The /tour-code command and the `code_tour_write` tool; the panel and its buttons are `Panel`'s. */
export class Consumer {
  constructor(
    private readonly host: Host,
    readonly panel: Panel,
    private readonly workspace: string,
  ) {}

  async invoke(
    occurrenceId: string,
    scope: PluginHostScope,
    handlerId: string,
    input: Json,
  ): Promise<Json> {
    if (scope.profileId !== this.host.instance.profileId) throw new Error("Profile mismatch");
    if (handlerId === COMMAND) {
      const said = (input as { arguments?: { text?: unknown } } | null)?.arguments?.text ?? "";
      if (typeof said !== "string" || said.length > 14_000)
        throw new Error("Use /tour-code <name>");
      return { status: clip(await this.panel.open(occurrenceId, scope, said), 256) };
    }
    if (handlerId === WRITE_TOOL) return this.write(occurrenceId, scope, input);
    throw new Error("Unknown handler");
  }

  /** Validates the tour against the code, then saves it through an approved write. */
  private async write(occurrenceId: string, scope: PluginHostScope, input: Json): Promise<Json> {
    const config = await this.host.settings(occurrenceId, scope);
    const done = (ok: boolean, summary: string, path = "", stale: Json[] = []): Json => ({
      type: "code-tour",
      ok,
      summary: clip(summary, 500),
      path,
      stale,
    });
    try {
      if (!input || typeof input !== "object" || Array.isArray(input))
        throw new TourError("Invalid input.");
      for (const key of Object.keys(input))
        if (!KEYS.includes(key)) throw new TourError(`Unknown argument “${key}”.`);
      const given = input as Record<string, Json>;
      const tour = parseTour({
        title: given["title"],
        description: given["description"],
        steps: given["steps"],
      });
      const id = idOf(typeof given["id"] === "string" ? given["id"] : tour.title);
      if (id === "") throw new TourError("id must hold letters or digits.");
      const stale = tour.steps.flatMap((step, at) => {
        const reason = checkStep(this.workspace, step).stale;
        return reason === "" ? [] : [{ step: at + 1, reason: clip(reason, 200) }];
      });
      if (stale.length > 0)
        return done(
          false,
          `Not saved: ${stale.length} step(s) point at code that is not there. Read the files and fix them: ${stale.map((item) => `step ${item.step}: ${item.reason}`).join(" ")}`,
          "",
          stale,
        );
      const label = await saveTour(
        this.host,
        occurrenceId,
        this.workspace,
        config,
        id,
        tour,
        given["replace"] === true,
      );
      return done(
        true,
        `Saved ${tour.steps.length} steps to ${label}. Play it with /tour-code ${id}.`,
        label,
      );
    } catch (error) {
      if (!(error instanceof TourError)) throw error;
      return done(false, error.message);
    }
  }

  async action(params: PluginHostMethodMap["plugin.view.action"]["params"]): Promise<Json> {
    if (params.scope.profileId !== this.host.instance.profileId)
      throw new Error("Profile mismatch");
    return { status: await this.panel.action(params) };
  }
}
