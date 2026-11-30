import type { ModelsSource } from "../../runtime/models.ts";
import type { Feature } from "../feature.ts";
import { effortFor, parseEffort, withEffort } from "./model.ts";
import type { EffortOnce } from "./once.ts";
import { showEffort } from "./status.ts";

export const MODEL_EFFORT = "model.effort";
const USAGE = "Use /effort low, medium, high, max or default, then next for the next prompt only.";

/**
 * `/effort <low|medium|high|max|default> [next]`: the session model's reasoning effort, for the
 * rest of the session or, with `next`, only until the next prompt is admitted. Levels map to the
 * model's own words (the runtime lists them per provider), and the status line names the effort.
 */
export function effortFeature(deps: {
  readonly source: ModelsSource;
  readonly once: EffortOnce;
}): Feature {
  return {
    id: "effort",
    install({ actions, app }) {
      const undo = actions.provide({
        id: MODEL_EFFORT,
        title: "Reasoning effort",
        run: async (argument) => {
          const asked = (argument ?? "").trim();
          const previous = await deps.source.controls();
          if (asked === "")
            return {
              ok: true,
              message: `Reasoning effort: ${previous?.effort ?? "model default"}.`,
            };
          const request = parseEffort(asked);
          if (request === undefined) return { ok: false, reason: USAGE };
          const listing = await deps.source.models();
          if (!listing.ok) return { ok: false, reason: listing.reason };
          const entry = listing.models.find((model) => model.key === listing.current);
          if (entry === undefined) return { ok: false, reason: "No model is selected." };
          const effort =
            request.level === undefined ? undefined : effortFor(request.level, entry.efforts);
          if (request.level !== undefined && effort === undefined)
            return {
              ok: false,
              reason:
                entry.efforts.length === 0
                  ? `${entry.name} takes no reasoning effort.`
                  : `${entry.name} takes ${entry.efforts.join(", ")}.`,
            };
          if (!request.once) deps.once.disarm();
          const chosen = await deps.source.select(entry, withEffort(previous, effort), false);
          if (!chosen.ok) return chosen;
          showEffort(app, effort);
          if (request.once)
            deps.once.arm(async () => {
              // A model picked in between keeps its own choice.
              if ((await deps.source.current()) !== entry.model) return;
              await deps.source.select(entry, previous, false);
              showEffort(app, previous?.effort);
            });
          return {
            ok: true,
            message: `Reasoning effort: ${effort ?? "model default"}${request.once ? " for the next prompt" : ""}.`,
          };
        },
      });
      return undo;
    },
  };
}
