import { useEffect, useEffectEvent } from "react";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useShortcut } from "../../ui/shortcut.ts";
import { announce } from "../linear/announce.ts";

/**
 * Linear mode draws no page: a setup step says its title, its text and the keys that go on, once
 * as it opens.
 */
export function useStepSpoken(step: {
  readonly id: string;
  /** The id the title and text go by. */
  readonly headId: string;
  readonly title: string;
  readonly first: boolean;
  /** The labels of the buttons that go on and pass the step, where it has them. */
  readonly next: string | undefined;
  readonly skip: string | undefined;
}): void {
  const { config } = useEnvironment();
  const commands = useShortcut("palette.open") ?? "/";
  const linear = config.appearance.linear;
  const say = useEffectEvent(() => {
    const { id, headId, title, first } = step;
    const text = config.onboarding.text;
    const lines =
      headId === "welcome"
        ? [text["welcomeBody"], text["welcomeTime"]]
        : [fill(text[`${headId}Body`] ?? "", { commands })];
    const forth = step.next ?? text["finish"] ?? "";
    const how = [
      id === "provider"
        ? `Type to search providers. Tab to one and press Enter to sign in, or Tab to ${forth}.`
        : `Press Enter: ${forth}.`,
      ["theme", "starter", "bundles", "grants", "import"].includes(id)
        ? "The arrows move between choices."
        : "",
      ["bundles", "grants", "import"].includes(id) ? "Space selects." : "",
      step.skip === undefined || id === "provider" ? "" : `Press s: ${step.skip}.`,
      `Escape: ${(first ? text["skipAll"] : text["back"]) ?? ""}.`,
    ];
    announce([`${title}.`, ...lines, ...how].filter(Boolean).join(" "));
  });
  // Not again when a choice on the step changes a label.
  useEffect(() => {
    if (linear) say();
  }, [linear, step.headId]);
}
