import type { OriginalRef } from "../../runtime/originals.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { Feature } from "../feature.ts";
import { bindPage } from "../page.ts";
import { createOriginals } from "./model.ts";
import { OriginalsView } from "./view.tsx";

export const ORIGINALS_OPEN = "originals.open";

/** `originals.open` takes the reference as JSON: `{"submissionId": ..., "effectId": ...}`. */
export const originalArgument = (ref: OriginalRef): string => JSON.stringify(ref);

function parseRef(argument: string | undefined): OriginalRef | undefined {
  try {
    const value: unknown = JSON.parse(argument ?? "");
    if (typeof value !== "object" || value === null) return undefined;
    const { submissionId, effectId } = value as Record<string, unknown>;
    return typeof submissionId === "string" && typeof effectId === "string"
      ? { submissionId, effectId }
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Stored originals of tool outputs: a tool card offers the page for its call, where the original
 * is read by byte windows, pinned, and the retention days are set. Built per client.
 */
export function originalsFeature(deps: { readonly control: RuntimeControl }): Feature {
  return {
    id: "originals",
    install({ slots, actions, config }) {
      const page = createOriginals({ control: () => deps.control.originals, config });
      const unbind = bindPage(slots, "originals", page.state, () => <OriginalsView page={page} />);
      const undo = actions.provide({
        id: ORIGINALS_OPEN,
        title: "Original output",
        palette: false,
        async run(argument) {
          const ref = parseRef(argument);
          if (ref === undefined) return { ok: false, reason: "No stored original named." };
          await page.open(ref);
          return undefined;
        },
      });
      return () => {
        undo();
        unbind();
        page.dispose();
      };
    },
  };
}
