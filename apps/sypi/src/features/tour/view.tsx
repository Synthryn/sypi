import { useEffect, useRef, type ReactElement } from "react";
import { TextArea, useRenderContext, type DirectHandle } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import { regionsFor } from "../../shell/regions.ts";
import type { AppStore } from "../../state/app-state.ts";
import { useSlots } from "../../slots/slot.tsx";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { HintLine } from "../hint-line.tsx";
import { fill } from "../session-commands/model.ts";
import { Button } from "../../ui/button.tsx";
import { ModalSheet } from "../modal-sheet.tsx";
import { Refocus } from "../ui.tsx";
import { actionLabel, fillActions, type Tour } from "./model.ts";

/** Steps about a sidebar: without it on screen the card says so. */
const SIDEBAR_STEP: Readonly<Record<string, "left" | "right">> = {
  sidebarLeft: "left",
  sidebarRight: "right",
};
/** An action whose key the card shows. */
const ACTIONS: Readonly<Record<string, string>> = {
  sidebarLeft: "sidebar.left.toggle",
  sidebarRight: "sidebar.right.toggle",
  palette: "palette.open",
  settings: "settings.open",
};

const KEYS = { Escape: "close", s: "close", ArrowLeft: "back", b: "back" } as const;
const FORWARD = new Set(["ArrowRight", "Enter", " ", "n"]);

/** The guided tour: one step at a time in a dialog, fullscreen on a phone. */
export function TourView({
  tour,
  app,
  actions,
}: {
  readonly tour: Tour;
  readonly app: AppStore;
  readonly actions: ActionRegistry;
}): ReactElement | null {
  const { theme, config } = useEnvironment();
  const { columns, rows } = useRenderContext().viewport;
  const { open, step, steps } = useStore(tour.state, (s) => s);
  const zen = useStore(app, (s) => s.zen === true);
  const registry = useSlots();
  const field = useRef<DirectHandle>(null);
  useEffect(() => field.current?.focus(), [step, open]);
  // Closing hands the focus back to the composer, not to whatever the modal restored it to.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && !open && actions.get("composer.focus") !== undefined) {
      void actions.run("composer.focus");
    }
    wasOpen.current = open;
  }, [open, actions]);
  const id = steps[step];
  if (!open || id === undefined) return null;

  const text = config.tour.text;
  const { layout } = config;
  const needs = SIDEBAR_STEP[id];
  const shown = regionsFor(layout, columns, rows, zen);
  // A sidebar is on screen when the size allows it and something draws in it.
  const hidden =
    needs !== undefined && (!shown[needs] || registry.resolve(`sidebar.${needs}`).length === 0);
  const last = step === steps.length - 1;
  const { gap } = theme.spacing[config.density];
  const label = (action: string): string => actionLabel(config, actions, action);
  const body = fillActions(text[`${id}Body`] ?? "", label);
  const action = ACTIONS[id];
  const key = action === undefined ? "" : label(action);

  const press = (run: () => void) => (): void => {
    run();
    field.current?.focus();
  };

  const onKeyDown = (event: {
    readonly key: string;
    readonly modifiers: readonly string[];
    preventDefault(): void;
    stopPropagation(): void;
  }): void => {
    // The catcher is a text field only for the focus: what is typed into it must not show.
    if (event.key.length === 1 && !event.modifiers.some((m) => m !== "shift")) {
      event.preventDefault();
    }
    if (event.modifiers.length > 0) return;
    const move = FORWARD.has(event.key) ? "next" : (KEYS as Record<string, string>)[event.key];
    if (move === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (move === "next") tour.next();
    else if (move === "back") tour.back();
    else tour.close();
  };

  return (
    <Refocus.Provider value={() => field.current?.focus()}>
      <ModalSheet
        label={text[`${id}Title`] ?? ""}
        title={text[`${id}Title`] ?? ""}
        onClose={() => tour.close()}
        width={config.tour.width}
        initialFocus={field}
        footer={
          <>
            <span className={`text-subtle ${theme.typography.chrome}`}>
              {fill(text["stepCount"] ?? "", { n: step + 1, total: steps.length })}
            </span>
            <div style={{ width: "1rem", height: "1rem" }}>
              <TextArea
                ref={field}
                className="h-full w-full text-ink caret-surface"
                onKeyDown={onKeyDown}
              />
            </div>
            <div className="flex-1" />
            <Button label={text["back"] ?? ""} onPress={press(() => tour.back())} />
            <Button
              variant="quiet"
              label={text["skip"] ?? ""}
              onPress={press(() => tour.close())}
            />
            <Button
              variant="primary"
              label={(last ? text["finish"] : text["next"]) ?? ""}
              onPress={press(() => tour.next())}
            />
          </>
        }
      >
        <div className={`flex flex-col ${gap} ${theme.typography.body}`}>
          <span className="text-ink break-words">{body}</span>
          {hidden && <span className="text-warning">{text["hidden"]}</span>}
          {key !== "" && (
            <div className="flex flex-row">
              <span className={`px-1 bg-raised text-ink ${theme.radius.control}`}>{key}</span>
            </div>
          )}
          <HintLine hints={text["hints"] ?? ""} width={config.tour.width - 8} align="text-left" />
        </div>
      </ModalSheet>
    </Refocus.Provider>
  );
}
