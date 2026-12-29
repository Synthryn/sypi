import { useContext, useEffect, useRef, useState, type ReactElement } from "react";
import type { DirectHandle, DirectLayoutEvent } from "@synthryn/sytui";
import { revealIn } from "../../extensions/reveal.ts";
import type { SypiConfig } from "../../../config/schema.ts";
import { useStore } from "../../../state/store.ts";
import { createStore } from "../../../state/create-store.ts";
import { useEnvironment } from "../../../theme/context.tsx";
import { statuslineConfig } from "../../../config/domains/statusline.ts";
import {
  MODEL_FORMATS,
  POSITIONS,
  SEPARATOR_STYLES,
} from "../../../config/domains/statusline-style.ts";
import type { SettingDefinition } from "../../../config/registry.ts";
import { PRESETS } from "../../statusline/presets.ts";
import { BUILTIN_SEGMENTS } from "../../statusline/segments.ts";
import { StatusLine } from "../../statusline/view.tsx";
import { pressed } from "./chords.ts";
import { Button } from "../../../ui/button.tsx";
import { ListRow } from "../../../ui/list.tsx";
import { Refocus } from "../../../ui/page-focus.ts";
import { gap, px } from "../../../ui/space.ts";
import { testIdKey } from "../../../ui/test-id.ts";
import { PanelFrame } from "./frame.tsx";
import { idsOf } from "./list-model.ts";
import {
  GROUPS,
  layoutOf,
  moveGroup,
  reorder,
  reprioritize,
  rowsOf,
  valuesOf,
  type Layout,
} from "./statusline-model.ts";
import type { Panel, PanelContext, PanelKey } from "./types.ts";

const PREFIX = "statusline.segment.";
const LEFT = "statusline.left";
const CENTER = "statusline.center";
const RIGHT = "statusline.right";
/** Columns of the phone preview. */
const PHONE = 45;
const PRIORITY = "statusline.priority";
const UNLISTED = "statusline.unlisted";

/** Choice settings the editor offers as buttons under the segment lists, each press stepping to the next option; the preview follows each at once. */
const LOOKS: readonly { readonly id: string; readonly options: readonly string[] }[] = [
  { id: "statusline.position", options: POSITIONS },
  { id: "statusline.separatorStyle", options: SEPARATOR_STYLES },
  { id: "statusline.modelFormat", options: MODEL_FORMATS },
];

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
      left: idsOf(page.get(LEFT)),
      center: idsOf(page.get(CENTER)),
      right: idsOf(page.get(RIGHT)),
      priority: idsOf(page.get(PRIORITY)),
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
      [CENTER, values.center],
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
    const refocus = useContext(Refocus);
    const editors = config.editors;
    useStore(page.state, (state) => state);
    useStore(cursor, (id) => id);
    const [room, setRoom] = useState<number>();
    const box = useRef<DirectHandle>(null);
    const row = useRef<DirectHandle>(null);
    const shown = layout();
    const rows = rowsOf(shown);
    const at = current(rows);
    /** Every status line setting as staged in this page, so the previews show unsaved choices. */
    const preview = statuslineConfig(
      <T,>(definition: SettingDefinition<T>) => page.get(definition.id) as T,
    );
    useEffect(() => {
      if (row.current !== null) revealIn(box.current, row.current);
    }, [at]);
    const heading = {
      left: editors.groupLeft,
      center: editors.groupCenter,
      right: editors.groupRight,
      hidden: editors.groupHidden,
    };
    return (
      <PanelFrame title={editors.titleStatusline} hint={editors.hintStatusline}>
        <span className={`${px(1)} text-subtle`}>{editors.presets}</span>
        <div className={`flex flex-row flex-wrap ${gap(1)} ${px(1)}`}>
          {PRESETS.map((preset) => (
            <Button
              key={preset.id}
              testId={`panel-button-${testIdKey(preset.name)}`}
              label={preset.name}
              onPress={() => {
                for (const [key, value] of Object.entries(preset.values))
                  if (page.get(`statusline.${key}`) !== value) page.set(`statusline.${key}`, value);
              }}
            />
          ))}
        </div>
        <span className={`${px(1)} text-subtle`}>{editors.preview}</span>
        <div
          className="flex flex-col"
          onLayoutChange={(event: DirectLayoutEvent) => setRoom(event.contentRect.width)}
        >
          <StatusLine
            app={ctx.app}
            client={ctx.client}
            settings={preview}
            {...(room === undefined ? {} : { width: room })}
          />
        </div>
        <span className={`${px(1)} text-subtle`}>
          {editors.previewNarrow.replace("{columns}", String(PHONE))}
        </span>
        <div className="flex flex-col" style={{ width: `${PHONE}rem`, maxWidth: "100%" }}>
          <StatusLine app={ctx.app} client={ctx.client} settings={preview} width={PHONE} />
        </div>
        <div ref={box} className="flex flex-col flex-1 min-h-0 overflow-y-auto">
          {GROUPS.map((group) => (
            <div key={group} className="flex flex-col">
              <span className={`${px(1)} ${theme.typography.strong} text-primary`}>
                {`${heading[group]} (${shown[group].length})`}
              </span>
              {shown[group].map((id) => (
                <div key={id} ref={id === at ? row : null}>
                  <ListRow
                    plain="inset"
                    tabStop={false}
                    reveal={false}
                    selected={id === at}
                    testId={`panel-row-${testIdKey(id)}`}
                    title={id}
                    accessory={
                      <span
                        className={`shrink-0 ${theme.typography.footnote}`}
                      >{`${editors.priority} ${shown.rank.indexOf(id) + 1}`}</span>
                    }
                    onPress={() => {
                      cursor.set(id);
                      refocus();
                    }}
                  />
                </div>
              ))}
            </div>
          ))}
        </div>
        <div className={`flex flex-row ${gap(1)} ${px(1)}`}>
          <Button
            testId={`panel-button-${testIdKey(editors.buttonLeft)}`}
            label={editors.buttonLeft}
            onPress={() => apply("left")}
          />
          <Button
            testId={`panel-button-${testIdKey(editors.buttonRight)}`}
            label={editors.buttonRight}
            onPress={() => apply("right")}
          />
          <Button
            testId={`panel-button-${testIdKey(editors.buttonUp)}`}
            label={editors.buttonUp}
            onPress={() => apply("up")}
          />
          <Button
            testId={`panel-button-${testIdKey(editors.buttonDown)}`}
            label={editors.buttonDown}
            onPress={() => apply("down")}
          />
        </div>
        <div className={`flex flex-row flex-wrap ${gap(1)} ${px(1)}`}>
          {LOOKS.map(({ id, options }) => {
            const label = `${page.definitions.find((d) => d.id === id)?.ui?.label ?? id}: ${String(page.get(id))}`;
            return (
              <Button
                key={id}
                testId={`panel-button-${testIdKey(label)}`}
                label={label}
                onPress={() =>
                  page.set(
                    id,
                    options[(options.indexOf(String(page.get(id))) + 1) % options.length],
                  )
                }
              />
            );
          })}
        </div>
        <span className={`${px(1)} text-subtle`}>{editors.moreSettings}</span>
      </PanelFrame>
    );
  }

  return {
    id: "statusline",
    tab: "Status line",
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
