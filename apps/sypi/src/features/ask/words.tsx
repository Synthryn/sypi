import type { ReactElement, ReactNode } from "react";
import type { SypiConfig } from "../../config/schema.ts";
import type { AskEntity } from "../../state/entities.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useAllowGate, type AllowGate } from "../../ui/read-to-end.tsx";
import { grants, type Asks } from "./model.ts";

/** What a question's card asks its {@link AllowGate}. */
export interface AskGate {
  readonly words: AllowGate;
  /** Words are still below: the next press on the answer shows them. */
  readonly rest: boolean;
  readonly submit: () => void;
}

/**
 * A question with an asker of its own may grant something (a package's permission, a secret file, a
 * server's form), so its words are read before it is answered. The agent's own question grants
 * nothing: one press answers it. Another `layout` of the same words has other rows.
 */
export function useAskGate(ask: AskEntity, asks: Asks, layout: unknown): AskGate {
  const { config } = useEnvironment();
  const words = useAllowGate(
    JSON.stringify([ask.id, ask.origin, ask.question, ask.options, layout]),
    config.ask.permissionGuardMillis,
  );
  const send = (): void => void asks.submit();
  return {
    words,
    rest: grants(ask) && words.rest,
    submit: grants(ask) ? () => words.allow(send) : send,
  };
}

/** What a question says, in a part that scrolls, so its answers stay on the card. */
export function AskWords({
  gate,
  className = "",
  children,
}: {
  readonly gate: AskGate;
  readonly className?: string;
  readonly children: ReactNode;
}): ReactElement {
  const { words } = gate;
  return (
    <>
      <div
        key={words.bodyKey}
        ref={words.scroller}
        className={`flex flex-col shrink min-h-[1rem] overflow-y-auto ${className}`}
        {...words.track}
      >
        {children}
      </div>
      {words.moreBelow}
    </>
  );
}

/** Who asks, when it is not the agent. */
export function AskOrigin({ ask }: { readonly ask: AskEntity }): ReactElement | null {
  if (ask.origin === undefined) return null;
  return (
    <div className="flex flex-row flex-wrap gap-x-1 shrink-0" data-testid="ask-origin">
      <span className="text-subtle break-words">{ask.origin.id}</span>
      <span className="text-subtle break-words">{ask.origin.origin}</span>
    </div>
  );
}

/** The key hints of a card whose words are unread: Enter shows the rest of them. */
export const restHints = (hints: string, config: SypiConfig): string =>
  hints.replace(/\bEnter \S+/u, `Enter ${config.pluginViews.showRest.toLowerCase()}`);

/** What the answers mean, for a card whose buttons hold only their labels. */
export function OptionNotes({
  options,
}: {
  readonly options: AskEntity["options"];
}): ReactElement[] {
  return options.flatMap(({ label, description }) =>
    description === null
      ? []
      : [
          <span key={label} className="text-subtle break-words shrink-0">
            {`${label}: ${description}`}
          </span>,
        ],
  );
}
