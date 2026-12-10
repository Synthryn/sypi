import { useEffect, useRef, type ReactElement } from "react";
import { Dialog, Modal, ModalOverlay, TextArea, useRenderContext, type DirectHandle } from "sytui";
import type { ActionRegistry } from "../../actions/registry.ts";
import type { TourConfig } from "../../config/domains/tour.ts";
import { regionsFor } from "../../shell/regions.ts";
import type { AppStore } from "../../state/app-state.ts";
import { useSlots } from "../../slots/slot.tsx";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { HintLine } from "../hint-line.tsx";
import { Button } from "../../ui/button.tsx";
import { Refocus } from "../../ui/page-focus.ts";
import { actionLabel, fillActions, type Tour } from "./model.ts";
import { regionRect, type TourRegion } from "./regions.ts";
import { fill } from "../../text/template.ts";
import { Capped, LESS_ONE_CELL, Rounded } from "../../ui/rounded.tsx";
import { px } from "../../ui/space.ts";

type StepId = TourConfig["steps"][number];
type Anchor = "center" | "top" | "bottom" | "left" | "right";
type Inset = "composer" | "approval" | "status";

interface Spot {
  readonly anchor: Anchor;
  /** Which bottom edge a `bottom` callout sits above. */
  readonly inset?: Inset;
  /** The sidebar the step is about: without it on screen the card is centred. */
  readonly needs?: "left" | "right";
  /** An action whose key the card shows. */
  readonly action?: string;
  /** The part of the screen the step outlines, when it is on screen. */
  readonly region?: TourRegion;
}

/** Where each callout points: the region it is about, so the card sits beside it. */
const SPOTS: Readonly<Record<StepId, Spot>> = {
  welcome: { anchor: "center" },
  transcript: { anchor: "center", region: "transcript" },
  composer: { anchor: "bottom", inset: "composer", region: "composer" },
  approvals: { anchor: "bottom", inset: "approval", region: "approvals" },
  statusline: { anchor: "bottom", inset: "status", region: "statusline" },
  sidebarLeft: {
    anchor: "left",
    needs: "left",
    action: "sidebar.left.toggle",
    region: "sidebarLeft",
  },
  sidebarRight: {
    anchor: "right",
    needs: "right",
    action: "sidebar.right.toggle",
    region: "sidebarRight",
  },
  palette: { anchor: "top", action: "palette.open" },
  settings: { anchor: "center", action: "settings.open" },
  extensions: { anchor: "center" },
};

const KEYS = { Escape: "close", s: "close", ArrowLeft: "back", b: "back" } as const;
const FORWARD = new Set(["ArrowRight", "Enter", " ", "n"]);

/** The guided tour: one callout at a time, beside the region it is about or centred when it cannot be. */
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
  const spot = SPOTS[id];
  const shown = regionsFor(layout, columns, rows, zen);
  // A sidebar is on screen when the size allows it and something draws in it.
  const hidden =
    spot.needs !== undefined &&
    (!shown[spot.needs] || registry.resolve(`sidebar.${spot.needs}`).length === 0);
  const centred =
    columns < config.tour.centerBelowColumns ||
    rows < config.tour.centerBelowRows ||
    hidden ||
    spot.anchor === "center";
  const anchor: Anchor = centred ? "center" : spot.anchor;
  const last = step === steps.length - 1;
  const cardColumns = Math.min(config.tour.width, columns - 2);
  const { gap, padCard } = theme.spacing[config.density];
  const label = (action: string): string => actionLabel(config, actions, action);
  // Measured from the shell's own element, so it follows the window and the layout settings.
  const rect = config.tour.highlight && spot.region !== undefined ? regionRect(spot.region) : null;
  const bottom =
    spot.inset === "status"
      ? 1
      : config.tour.composerRows + (spot.inset === "approval" ? layout.dockMinRows : 0);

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

  const edges: Record<Anchor, { cls: string; style: Record<string, string> }> = {
    center: { cls: "items-center justify-center", style: {} },
    top: { cls: "items-center justify-start", style: { paddingTop: "1rem" } },
    bottom: { cls: "items-center justify-end", style: { paddingBottom: `${bottom}rem` } },
    left: {
      cls: "items-start justify-center",
      style: { paddingLeft: `${layout.leftSidebarWidth}ch` },
    },
    right: {
      cls: "items-end justify-center",
      style: { paddingRight: `${layout.rightSidebarWidth}ch` },
    },
  };
  const pointer = centred
    ? ""
    : {
        top: text["pointerUp"],
        bottom: text["pointerDown"],
        left: text["pointerLeft"],
        right: text["pointerRight"],
      }[anchor as Exclude<Anchor, "center">];
  const body = fillActions(text[`${id}Body`] ?? "", label);
  const key = spot.action === undefined ? "" : label(spot.action);
  const sideways = anchor === "left" || anchor === "right";
  const mark = <span className="text-accent shrink-0">{pointer}</span>;

  const card = (
    <Rounded
      fill="bg-raised"
      radius="rounded-dialog"
      pad={padCard}
      cellPad={px(1)}
      className={`flex flex-col ${gap}`}
      style={{ width: `${cardColumns}ch` }}
    >
      <div className="flex flex-row items-center">
        <span className={`flex-1 ${theme.typography.title} ${theme.typography.strong} text-ink`}>
          {text[`${id}Title`]}
        </span>
        <span className={`text-subtle ${theme.typography.chrome}`}>
          {fill(text["stepCount"] ?? "", { n: step + 1, total: steps.length })}
        </span>
      </div>
      <span className="text-ink break-words">{body}</span>
      {hidden && <span className="text-warning">{text["hidden"]}</span>}
      {key !== "" && (
        <div className="flex flex-row">
          <Capped
            fill="bg-raised"
            radius="rounded-chip"
            pad="px-chip-x"
            capPad={LESS_ONE_CELL["px-chip-x"] ?? "px-0"}
            className="text-ink"
          >
            {key}
          </Capped>
        </div>
      )}
      <HintLine hints={text["hints"] ?? ""} width={cardColumns - 4} align="text-left" />
      <div className={`flex flex-row flex-wrap items-center justify-end ${gap}`}>
        <div style={{ width: "1rem", height: "1rem" }}>
          <TextArea
            data-testid={"tour-keys"}
            ref={field}
            className="h-full w-full text-ink caret-surface"
            onKeyDown={onKeyDown}
          />
        </div>
        <div className="flex-1" />
        <Button testId="tour-back" label={text["back"] ?? ""} onPress={press(() => tour.back())} />
        <Button
          testId="tour-skip"
          variant="quiet"
          label={text["skip"] ?? ""}
          onPress={press(() => tour.close())}
        />
        <Button
          testId="tour-next"
          variant="primary"
          label={(last ? text["finish"] : text["next"]) ?? ""}
          onPress={press(() => tour.next())}
        />
      </div>
    </Rounded>
  );
  return (
    <ModalOverlay isOpen onOpenChange={(next) => !next && tour.close()}>
      <Modal className="w-full h-full">
        <Dialog aria-label={text[`${id}Title`] ?? ""} className="w-full h-full">
          <Refocus.Provider value={() => field.current?.focus()}>
            <div
              className={`relative flex flex-col w-full h-full ${edges[anchor].cls} ${theme.typography.body}`}
              style={edges[anchor].style}
            >
              {rect !== null && (
                <div
                  className={`absolute border border-accent rounded-control`}
                  // A column is a `ch`; a `rem` is two columns wide and one row tall.
                  style={{
                    left: `${rect.column}ch`,
                    top: `${rect.row}rem`,
                    width: `${rect.width}ch`,
                    height: `${rect.height}rem`,
                  }}
                />
              )}
              {anchor === "top" && mark}
              {sideways ? (
                <div className="flex flex-row items-center">
                  {anchor === "left" && mark}
                  {card}
                  {anchor === "right" && mark}
                </div>
              ) : (
                card
              )}
              {anchor === "bottom" && mark}
            </div>
          </Refocus.Provider>
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
