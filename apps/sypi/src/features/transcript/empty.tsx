import type { ReactElement } from "react";
import type { ActionRegistry } from "../../actions/registry.ts";
import { Slot } from "../../slots/slot.tsx";
import { GemMark } from "../../shell/gem-mark.tsx";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStaged } from "../../shell/stage.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Button } from "../../ui/button.tsx";
import { useMetrics } from "../../ui/metrics.ts";
import { gap as gapOf } from "../../ui/space.ts";
import { KeyHints } from "../key-hints.tsx";
import { fill } from "../session-commands/model.ts";

export interface HomeProps {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly actions: ActionRegistry;
  /** Drawn under the centred composer of the landing: no heading of its own, as wide as the composer. */
  readonly landing?: boolean;
}

/** The model the session runs on, or the button that opens the picker while none is chosen. */
export function ModelButton({ app, actions }: Omit<HomeProps, "client">): ReactElement {
  const { theme, config } = useEnvironment();
  const text = config.emptyState;
  const model = useStore(app, (s) => s.runtime?.model);
  const chooseModel = (): void => void actions.run("model.pick");
  return model === undefined ? (
    <button
      className={`px-2 bg-accent text-on-accent focus-visible:ring-2 focus-visible:ring-accent ${theme.radius.control}`}
      onClick={chooseModel}
    >
      {text.chooseModel}
    </button>
  ) : (
    <button
      className={`px-2 bg-raised text-ink focus-visible:ring-2 focus-visible:ring-accent ${theme.radius.control}`}
      onClick={chooseModel}
    >
      {fill(text.model, { model })}
    </button>
  );
}

/** Starting points: choosing one fills the composer instead of sending. Tall tappable chips, stacked on a phone. */
export function Suggestions({ client, actions }: Omit<HomeProps, "app">): ReactElement {
  const { config } = useEnvironment();
  const { touch } = useMetrics();
  const sessionId = useStore(client, (s) => s.activeSessionId) ?? "";
  return (
    <div className={`${touch ? "flex flex-col" : "grid grid-cols-2"} ${gapOf(1)}`}>
      {config.emptyState.suggestions.map((prompt) => (
        <Button
          key={prompt}
          label={prompt}
          icon="prompt"
          iconOnly={false}
          variant="secondary"
          className="w-full"
          onPress={() => {
            client.setDraft(sessionId, prompt);
            if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
          }}
        />
      ))}
    </div>
  );
}

/** The transcript before the first message: the `home` surface (a home dashboard replaces its default). */
export function EmptyState(props: HomeProps): ReactElement | null {
  // On the landing the shell draws it under the composer (`hero.below`).
  return useStaged(props.app) !== undefined ? null : <Slot id="home" props={props} />;
}

/** The default `home` surface: a welcome card with the model, suggestions and key hints. */
export function WelcomeCard({ client, app, actions, landing }: HomeProps): ReactElement {
  const { theme, config } = useEnvironment();
  const text = config.emptyState;
  const { pad, padCard, gap } = theme.spacing[config.density];
  return (
    <div
      className={`flex flex-1 flex-col items-center ${landing === true ? "" : "justify-center"} ${pad}`}
    >
      <div
        className={`flex flex-col items-center ${landing === true ? "w-full" : `w-[${text.width}ch] border border-border bg-surface ${theme.radius.card} ${padCard}`} max-w-full ${gap}`}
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
        <KeyHints hints={text.hints} align="justify-center" />
      </div>
    </div>
  );
}
