import type { ReactElement } from "react";
import type { ActionRegistry } from "../../actions/registry.ts";
import { Slot } from "../../slots/slot.tsx";
import { GemMark } from "../../shell/gem-mark.tsx";
import type { AppStore } from "../../state/app-state.ts";
import type { ClientStore } from "../../state/client-store.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { KeyHints } from "../key-hints.tsx";
import { fill } from "../session-commands/model.ts";

export interface HomeProps {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly actions: ActionRegistry;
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

/** Starting points: choosing one fills the composer instead of sending. */
export function Suggestions({
  client,
  actions,
  align = "justify-center",
}: Omit<HomeProps, "app"> & { readonly align?: string }): ReactElement {
  const { theme, config } = useEnvironment();
  const sessionId = useStore(client, (s) => s.activeSessionId) ?? "";
  const { gap } = theme.spacing[config.density];
  return (
    <div className={`flex flex-row flex-wrap ${align} ${gap}`}>
      {config.emptyState.suggestions.map((prompt) => (
        <button
          key={prompt}
          className={`px-2 bg-raised text-ink focus-visible:ring-2 focus-visible:ring-accent ${theme.radius.control}`}
          onClick={() => {
            client.setDraft(sessionId, prompt);
            if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
          }}
        >
          {prompt}
        </button>
      ))}
    </div>
  );
}

/** The transcript before the first message: the `home` surface (a home dashboard replaces its default). */
export function EmptyState(props: HomeProps): ReactElement {
  return <Slot id="home" props={props} />;
}

/** The default `home` surface: a welcome card with the model, suggestions and key hints. */
export function WelcomeCard({ client, app, actions }: HomeProps): ReactElement {
  const { theme, config } = useEnvironment();
  const text = config.emptyState;
  const { pad, padCard, gap } = theme.spacing[config.density];
  return (
    <div className={`flex flex-1 flex-col items-center justify-center ${pad}`}>
      <div
        className={`flex flex-col items-center w-[${text.width}ch] max-w-full border border-border bg-surface ${theme.radius.card} ${padCard} ${gap}`}
      >
        <GemMark />
        <span className={`${theme.typography.title} ${theme.typography.strong} text-ink`}>
          {text.title}
        </span>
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
