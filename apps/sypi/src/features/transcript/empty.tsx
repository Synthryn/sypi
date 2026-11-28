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

/** The transcript before the first message: a welcome card with the model, suggestions and key hints. */
export function EmptyState({
  client,
  app,
  actions,
}: {
  readonly client: ClientStore;
  readonly app: AppStore;
  readonly actions: ActionRegistry;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const text = config.emptyState;
  const sessionId = useStore(client, (s) => s.activeSessionId) ?? "";
  const model = useStore(app, (s) => s.runtime?.model);
  const { pad, padCard, gap } = theme.spacing[config.density];
  const chip = `px-2 bg-raised text-ink ${theme.radius.control}`;
  const primary = `px-2 bg-accent text-on-accent ${theme.radius.control}`;
  const chooseModel = (): void => void actions.run("model.pick");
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
        {model === undefined ? (
          <button className={primary} onClick={chooseModel}>
            {text.chooseModel}
          </button>
        ) : (
          <button className={chip} onClick={chooseModel}>
            {fill(text.model, { model })}
          </button>
        )}
        <div className={`flex flex-row flex-wrap justify-center ${gap}`}>
          {text.suggestions.map((prompt) => (
            <button
              key={prompt}
              className={chip}
              onClick={() => {
                client.setDraft(sessionId, prompt);
                if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
              }}
            >
              {prompt}
            </button>
          ))}
        </div>
        <Slot id="empty.tip" />
        <KeyHints hints={text.hints} align="justify-center" />
      </div>
    </div>
  );
}
