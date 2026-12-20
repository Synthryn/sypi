import { useState, type ReactElement, type ReactNode } from "react";
import type { ActionRegistry } from "../../actions/registry.ts";
import { Slot, useUiMode } from "../../slots/slot.tsx";
import { GemMark } from "../../shell/gem-mark.tsx";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStaged } from "../../shell/stage.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { Card } from "../../ui/surfaces.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { gap as gapOf } from "../../ui/space.ts";
import { KeyHints } from "../key-hints.tsx";
import { useActionLabel } from "../tour/label.ts";
import { fillActions } from "../tour/model.ts";
import { fill } from "../../text/template.ts";

export interface HomeProps {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly actions: ActionRegistry;
  /** Drawn under the centred composer of the landing: no heading of its own, as wide as the composer. */
  readonly landing?: boolean;
}

/** The model the session runs on, or the button that opens the picker while none is chosen. */
export function ModelButton({ app, actions }: Omit<HomeProps, "client">): ReactElement {
  const { config } = useEnvironment();
  const text = config.emptyState;
  const model = useStore(app, (s) => s.runtime?.model);
  const chooseModel = (): void => void actions.run("model.pick");
  return (
    <Button
      testId={model === undefined ? "transcript-choose-model" : "transcript-model"}
      label={model === undefined ? text.chooseModel : fill(text.model, { model })}
      variant="secondary"
      size="compact"
      className="self-center"
      onPress={chooseModel}
    />
  );
}

/** A suggestion card: surface at rest, raised under the pointer, tinted while pressed. */
const CARD = "w-full bg-surface data-[hovered]:bg-raised data-[pressed]:bg-selected";

/** Rows the suggestions need for `count` buttons in rows of `perRow`, one blank row between rows. */
const rowsFor = (count: number, perRow: number, buttonRows: number): number => {
  const lines = Math.ceil(count / perRow);
  return lines * buttonRows + Math.max(0, lines - 1);
};

/**
 * Starting points: choosing one fills the composer instead of sending. Tall tappable chips, stacked
 * on a phone. With a `room` (rows) too small for all of them the ones that fit are drawn, the last
 * place going to a More chip that opens the rest, so nothing is cut without a sign.
 */
export function Suggestions({
  client,
  actions,
  room,
}: Omit<HomeProps, "app"> & { readonly room?: number }): ReactElement {
  const { config } = useEnvironment();
  const { touch, buttonRows } = useMetrics();
  const [open, setOpen] = useState(false);
  const sessionId = useStore(client, (s) => s.activeSessionId) ?? "";
  const { suggestions, more, less } = config.emptyState;
  const perRow = touch ? 1 : 2;
  const total = suggestions.length;
  const cramped = room !== undefined && more !== "" && rowsFor(total, perRow, buttonRows) > room;
  // The chip is a place of its own: the suggestions are the most that fit beside it, perhaps none.
  let fit = total;
  if (cramped) while (fit > 0 && rowsFor(fit + 1, perRow, buttonRows) > (room ?? 0)) fit -= 1;
  const shown = cramped && !open ? suggestions.slice(0, fit) : suggestions;
  const chip = cramped && (
    <Button
      key="toggle"
      label={open ? less : more}
      icon="more"
      iconOnly={false}
      variant="secondary"
      className="w-full"
      onPress={() => setOpen(!open)}
    />
  );
  // Open, the list is taller than the room and scrolls: the chip leads so that Less stays in sight.
  return (
    <div className={`${touch ? "flex flex-col" : "grid grid-cols-2"} ${gapOf(1)}`}>
      {open && chip}
      {shown.map((prompt) => (
        <Button
          key={prompt}
          label={prompt}
          icon="prompt"
          iconOnly={false}
          variant="quiet"
          className={CARD}
          onPress={() => {
            client.setDraft(sessionId, prompt);
            if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
          }}
        />
      ))}
      {!open && chip}
    </div>
  );
}

/** The transcript before the first message: the `home` surface (a home dashboard replaces its default). */
export function EmptyState(props: HomeProps): ReactElement | null {
  // On the landing the full shell draws it under the composer (`hero.below`); the zen shell has no hero.
  const staged = useStaged(props.app) !== undefined;
  const mode = useUiMode();
  return staged && mode === "full" ? null : <Slot id="home" props={props} />;
}

/** The welcome's frame: the kit's outlined card, or bare on the landing page where the home surface frames it. */
function Frame({
  landing,
  className,
  children,
}: {
  readonly landing: boolean;
  readonly className: string;
  readonly children: ReactNode;
}): ReactElement {
  return landing ? (
    <div className={`flex flex-col ${className}`}>{children}</div>
  ) : (
    <Card fill="bg-surface" outline="border-border" className={className}>
      {children}
    </Card>
  );
}

/** The default `home` surface: a welcome card with the model, suggestions and key hints. */
export function WelcomeCard({ client, app, actions, landing }: HomeProps): ReactElement {
  const { theme, config } = useEnvironment();
  const label = useActionLabel(actions);
  const text = config.emptyState;
  // Zen has no sidebar to toggle, so its hint is left out.
  const hints =
    config.ui.mode === "zen"
      ? text.hints
          .split("  ")
          .filter((hint) => !hint.includes("{sidebar."))
          .join("  ")
      : text.hints;
  const { pad, gap } = theme.spacing[config.density];
  return (
    <div
      className={`flex flex-1 flex-col items-center ${landing === true ? "" : "justify-center"} ${pad}`}
    >
      <Frame
        landing={landing === true}
        className={`items-center ${landing === true ? "w-full" : `w-[${text.width}ch]`} max-w-full ${gap}`}
      >
        {landing !== true && <GemMark />}
        {landing !== true && (
          <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
            {text.title}
          </span>
        )}
        <span className={`${theme.typography.body} text-subtle text-center`}>
          {config.labels.emptyTranscript}
        </span>
        <ModelButton app={app} actions={actions} />
        <Suggestions client={client} actions={actions} />
        <Slot id="empty.tip" />
        <KeyHints hints={fillActions(hints, label)} align="justify-center" />
      </Frame>
    </div>
  );
}
