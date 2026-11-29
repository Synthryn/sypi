import { useState, type ReactElement } from "react";
import type { DirectLayoutEvent } from "sytui";
import type { SypiConfig } from "../../../config/schema.ts";
import { createStore, useStore } from "../../../state/store.ts";
import { useEnvironment } from "../../../theme/context.tsx";
import { BUILTIN_SEGMENTS } from "../../statusline/segments.ts";
import { StatusLine } from "../../statusline/view.tsx";
import { pressed } from "./chords.ts";
import { PanelButton, PanelFrame, PanelRow } from "./frame.tsx";
import {
  GROUPS,
  layoutOf,
  moveGroup,
  parseIds,
  reorder,
  reprioritize,
  rowsOf,
  valuesOf,
  type Layout,
} from "./statusline-model.ts";
import type { Panel, PanelContext, PanelKey } from "./types.ts";

const PREFIX = "statusline.segment.";
const LEFT = "statusline.left";
const RIGHT = "statusline.right";
const PRIORITY = "statusline.priority";
const UNLISTED = "statusline.unlisted";

type Operation = "left" | "right" | "up" | "down" | "more" | "less";

const chordOperations = (editors: SypiConfig["editors"]): readonly [string, Operation][] => [
  [editors.keyMoveLeft, "left"],
  [editors.keyMoveRight, "right"],
  [editors.keyMoveUp, "up"],
  [editors.keyMoveDown, "down"],
  [editors.keyPriorityUp, "more"],
  [editors.keyPriorityDown, "less"],
];

/** The status line editor: every known segment in Left, Right or Hidden, with a live preview. */
export function createStatuslinePanel(ctx: PanelContext): Panel {
  const { page } = ctx;
  const cursor = createStore<string | undefined>(undefined);

  const contributed = (): string[] =>
    ctx.slots.contributedUnder(PREFIX).map((slot) => slot.slice(PREFIX.length));
  /** Where plugin segments go in the saved settings, ignoring this editor's staged choice. */
  const savedUnlisted = (): string => {
    const definition = page.definitions.find((d) => d.id === UNLISTED);
    return definition === undefined ? "hidden" : String(page.settings.effective(definition).value);
  };
  const layout = (): Layout =>
    layoutOf({
      left: parseIds(page.get(LEFT)),
      right: parseIds(page.get(RIGHT)),
      priority: parseIds(page.get(PRIORITY)),
      unlisted: String(page.get(UNLISTED)),
      builtin: Object.keys(BUILTIN_SEGMENTS),
      contributed: contributed(),
    });
  const current = (rows: readonly string[]): string | undefined => {
    const id = cursor.get();
    return id !== undefined && rows.includes(id) ? id : rows[0];
  };

  /** Stage the settings that draw `next`; a hidden plugin segment also needs `unlisted` to say so. */
  const write = (next: Layout, withPriority: boolean): void => {
    const values = valuesOf(next);
    const hidesPlugin = next.hidden.some((id) => contributed().includes(id));
    const wanted: [string, string][] = [
      [LEFT, values.left],
      [RIGHT, values.right],
      ...(withPriority ? [[PRIORITY, values.priority] as [string, string]] : []),
      [UNLISTED, hidesPlugin ? "hidden" : savedUnlisted()],
    ];
    for (const [id, value] of wanted) if (page.get(id) !== value) page.set(id, value);
  };

  const apply = (operation: Operation): void => {
    const before = layout();
    const id = current(rowsOf(before));
    if (id === undefined) return;
    switch (operation) {
      case "left":
        return write(moveGroup(before, id, -1), false);
      case "right":
        return write(moveGroup(before, id, 1), false);
      case "up":
        return write(reorder(before, id, -1), false);
      case "down":
        return write(reorder(before, id, 1), false);
      case "more":
        return write(reprioritize(before, id, -1), true);
      case "less":
        return write(reprioritize(before, id, 1), true);
    }
  };

  function View(): ReactElement {
    const { config, theme } = useEnvironment();
    const editors = config.editors;
    useStore(page.state, (state) => state);
    useStore(cursor, (id) => id);
    const [room, setRoom] = useState<number>();
    const shown = layout();
    const rows = rowsOf(shown);
    const at = current(rows);
    const preview = {
      left: parseIds(page.get(LEFT)),
      right: parseIds(page.get(RIGHT)),
      priority: parseIds(page.get(PRIORITY)),
      unlisted: String(page.get(UNLISTED)) as "left" | "right" | "hidden",
    };
    const heading = {
      left: editors.groupLeft,
      right: editors.groupRight,
      hidden: editors.groupHidden,
    };
    return (
      <PanelFrame title={editors.titleStatusline} hint={editors.hintStatusline}>
        {GROUPS.map((group) => (
          <div key={group} className="flex flex-col">
            <span className={`px-2 ${theme.typography.strong} text-accent`}>
              {`${heading[group]} (${shown[group].length})`}
            </span>
            {shown[group].map((id) => (
              <PanelRow
                key={id}
                selected={id === at}
                text={id}
                note={`${editors.priority} ${shown.rank.indexOf(id) + 1}`}
                onClick={() => cursor.set(id)}
              />
            ))}
          </div>
        ))}
        <span className="px-2 text-subtle">{editors.preview}</span>
        <div
          className="flex flex-col"
          onLayoutChange={(event: DirectLayoutEvent) => setRoom(event.contentRect.width)}
        >
          <StatusLine
            app={ctx.app}
            client={ctx.client}
            layout={preview}
            {...(room === undefined ? {} : { width: room })}
          />
        </div>
        <div className="flex flex-row gap-2 px-2">
          <PanelButton label={editors.buttonLeft} onClick={() => apply("left")} />
          <PanelButton label={editors.buttonRight} onClick={() => apply("right")} />
          <PanelButton label={editors.buttonUp} onClick={() => apply("up")} />
          <PanelButton label={editors.buttonDown} onClick={() => apply("down")} />
        </div>
      </PanelFrame>
    );
  }

  return {
    id: "statusline",
    tab: "Appearance",
    title: (config) => config.editors.titleStatusline,
    chord: (config) => config.editors.keyStatusline,
    enter: () => cursor.set(undefined),
    key(event: PanelKey, config) {
      const rows = rowsOf(layout());
      const at = rows.indexOf(current(rows) ?? "");
      const step =
        event.modifiers.length === 0 ? { ArrowUp: -1, ArrowDown: 1 }[event.key] : undefined;
      if (step !== undefined) {
        cursor.set(rows[(at + step + rows.length) % rows.length]);
        return true;
      }
      const hit = chordOperations(config.editors).find(([chord]) => pressed(event, chord));
      if (hit === undefined) return false;
      apply(hit[1]);
      return true;
    },
    View,
  };
}
