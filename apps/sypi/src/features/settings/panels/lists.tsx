import { useContext, useEffect, useRef, type ReactElement } from "react";
import type { DirectHandle } from "@synthryn/sytui";
import type { SettingDefinition } from "../../../config/registry.ts";
import { createStore } from "../../../state/create-store.ts";
import { useStore } from "../../../state/store.ts";
import { useEnvironment } from "../../../theme/context.tsx";
import { revealIn } from "../../extensions/reveal.ts";
import { pressed } from "./chords.ts";
import { Button } from "../../../ui/button.tsx";
import { ListRow as Row } from "../../../ui/list.tsx";
import { Refocus } from "../../../ui/page-focus.ts";
import { gap, px } from "../../../ui/space.ts";
import { testIdKey } from "../../../ui/test-id.ts";
import { PanelFrame } from "./frame.tsx";
import {
  limitRows,
  listRows,
  moved,
  stepped,
  toggled,
  type LimitRow,
  type ListRow,
} from "./list-model.ts";
import type { Panel, PanelContext, PanelKey } from "./types.ts";

const LIST_PANEL = "list";

/**
 * One editor for the settings that carry an `editor`: an ordered list of choices (toggle, reorder)
 * or the per-provider limits table. The setting it edits is chosen with `show(id)`; it stages
 * through the page like every other change.
 */
export function createListPanel(ctx: PanelContext): {
  readonly panel: Panel;
  show(definition: SettingDefinition): void;
} {
  const { page } = ctx;
  const target = createStore<SettingDefinition | undefined>(undefined);
  const cursor = createStore(0);
  const providers = createStore<readonly string[]>([]);

  const rowsOf = (): readonly (ListRow | LimitRow)[] => {
    const definition = target.get();
    const editor = definition?.editor;
    if (definition === undefined || editor === undefined) return [];
    return editor.kind === "ordered"
      ? listRows(page.get(definition.id), editor.options)
      : limitRows(page.get(definition.id) as Record<string, number>, providers.get());
  };
  const at = (rows: readonly unknown[]): number =>
    Math.min(cursor.get(), Math.max(0, rows.length - 1));

  const write = (value: unknown): void => {
    const definition = target.get();
    if (definition === undefined) return;
    // The staged value must stay one the setting accepts (a list that may not be empty stays non-empty).
    if (!("error" in definition.parse(value))) page.set(definition.id, value);
  };
  /** Turns the cursor's choice on or off, or steps its cap. */
  const act = (kind: "toggle" | "more" | "fewer"): void => {
    const definition = target.get();
    const editor = definition?.editor;
    const rows = rowsOf();
    const row = rows[at(rows)];
    if (definition === undefined || editor === undefined || row === undefined) return;
    if (editor.kind === "ordered") {
      if (kind === "toggle") write(toggled(page.get(definition.id), editor.options, row.id));
    } else if (kind !== "toggle") {
      write(
        stepped(
          page.get(definition.id) as Record<string, number>,
          row.id,
          kind === "more" ? 1 : -1,
          editor.min,
          editor.max,
        ),
      );
    }
  };
  const reorder = (delta: 1 | -1): void => {
    const definition = target.get();
    const editor = definition?.editor;
    const row = rowsOf()[at(rowsOf())];
    if (definition === undefined || editor?.kind !== "ordered" || row === undefined) return;
    const value = moved(page.get(definition.id), editor.options, row.id, delta);
    write(value);
    const next = listRows(value, editor.options).findIndex((r) => r.id === row.id);
    if (next !== -1) cursor.set(next);
  };

  function View(): ReactElement {
    const { config, theme } = useEnvironment();
    const refocus = useContext(Refocus);
    const editors = config.editors;
    useStore(page.state, (state) => state);
    useStore(cursor, (n) => n);
    useStore(providers, (p) => p);
    const definition = useStore(target, (d) => d);
    const box = useRef<DirectHandle>(null);
    const row = useRef<DirectHandle>(null);
    const rows = rowsOf();
    const selected = at(rows);
    const ordered = definition?.editor?.kind === "ordered";
    useEffect(() => {
      if (row.current !== null) revealIn(box.current, row.current);
    }, [selected]);
    return (
      <PanelFrame
        title={definition?.ui.label ?? ""}
        hint={ordered ? editors.hintList : editors.hintLimits}
      >
        <span className={`${px(1)} text-subtle`}>{definition?.description ?? ""}</span>
        <div ref={box} className="flex flex-col flex-1 min-h-0 overflow-y-auto">
          {rows.map((item, index) => (
            <div key={item.id} ref={index === selected ? row : null}>
              <Row
                plain="inset"
                tabStop={false}
                reveal={false}
                selected={index === selected}
                testId={`settings-list-${item.id}`}
                title={item.id}
                accessory={
                  <span className={`shrink-0 ${theme.typography.footnote}`}>
                    {"on" in item
                      ? item.on
                        ? `${index + 1} ${editors.wordOn}`
                        : editors.wordOff
                      : item.cap === undefined
                        ? editors.noCap
                        : String(item.cap)}
                  </span>
                }
                onPress={() => {
                  cursor.set(index);
                  refocus();
                }}
              />
            </div>
          ))}
        </div>
        <div className={`flex flex-row flex-wrap ${gap(1)} ${px(1)}`}>
          {ordered ? (
            <>
              <Button
                testId={`panel-button-${testIdKey(editors.buttonToggle)}`}
                label={editors.buttonToggle}
                onPress={() => act("toggle")}
              />
              <Button
                testId={`panel-button-${testIdKey(editors.buttonUp)}`}
                label={editors.buttonUp}
                onPress={() => reorder(-1)}
              />
              <Button
                testId={`panel-button-${testIdKey(editors.buttonDown)}`}
                label={editors.buttonDown}
                onPress={() => reorder(1)}
              />
            </>
          ) : (
            <>
              <Button
                testId={`panel-button-${testIdKey(editors.buttonFewer)}`}
                label={editors.buttonFewer}
                onPress={() => act("fewer")}
              />
              <Button
                testId={`panel-button-${testIdKey(editors.buttonMore)}`}
                label={editors.buttonMore}
                onPress={() => act("more")}
              />
            </>
          )}
        </div>
      </PanelFrame>
    );
  }

  const panel: Panel = {
    id: LIST_PANEL,
    // Opened from its setting's row, never from a tab's buttons or a chord.
    tab: "",
    title: () => target.get()?.ui.label ?? "",
    chord: () => "",
    enter: () => cursor.set(0),
    key(event: PanelKey, config) {
      const editors = config.editors;
      const ordered = target.get()?.editor?.kind === "ordered";
      const rows = rowsOf();
      const step =
        event.modifiers.length === 0 ? { ArrowUp: -1, ArrowDown: 1 }[event.key] : undefined;
      if (step !== undefined) {
        cursor.set((at(rows) + step + rows.length) % Math.max(1, rows.length));
        return true;
      }
      if (ordered) {
        if (pressed(event, editors.keyMoveUp)) return (reorder(-1), true);
        if (pressed(event, editors.keyMoveDown)) return (reorder(1), true);
        if (event.modifiers.length === 0 && (event.key === "Enter" || event.key === " "))
          return (act("toggle"), true);
        return false;
      }
      if (event.modifiers.length !== 0) return false;
      if (event.key === "ArrowRight" || event.key === "Enter") return (act("more"), true);
      if (event.key === "ArrowLeft") return (act("fewer"), true);
      return false;
    },
    View,
  };

  return {
    panel,
    show(definition) {
      target.set(definition);
      if (definition.editor?.kind === "limits" && providers.get().length === 0) {
        // The registry is large and only this editor needs it: load it when the editor first opens.
        void import("../../../../../../packages/runtime/src/providers/registry.ts").then(
          (registry) =>
            providers.set(
              [...registry.NATIVE_PROVIDERS, ...registry.CHAT_PROVIDERS]
                .map((provider) => provider.id)
                .toSorted(),
            ),
        );
      }
    },
  };
}
