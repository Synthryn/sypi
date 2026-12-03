import type { ReactElement } from "react";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import { selectMessage } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import { Button } from "../../ui/button.tsx";
import { failureText, joinBlocks, ranTools } from "./failure.ts";

/** The words of the user message this turn answers: what Retry sends again. */
function requestBefore(state: ClientState, messageId: string): string | undefined {
  const ids = state.entities.sessions[selectMessage(state, messageId)?.sessionId ?? ""]?.messageIds;
  const at = ids?.indexOf(messageId) ?? -1;
  const asked = ids
    ?.slice(0, Math.max(at, 0))
    .findLast((id) => selectMessage(state, id)?.role === "user");
  return asked === undefined ? undefined : joinBlocks(state, asked);
}

/** The error card of a failed turn: what happened, in the provider's words when it gave them. */
export function FailedCard({
  client,
  messageId,
}: {
  client: ClientStore;
  messageId: string;
}): ReactElement {
  const { theme, config, actions } = useEnvironment();
  const t = config.transcript;
  const { gap } = theme.spacing[config.density];
  const copy = useCopy();
  const reason = useStore(client, (s) => selectMessage(s, messageId)?.failure?.reason);
  const blocked = useStore(client, (s) => selectMessage(s, messageId)?.failure?.blocked === true);
  const refused = useStore(client, (s) => selectMessage(s, messageId)?.failure?.refused === true);
  const limit = useStore(client, (s) => selectMessage(s, messageId)?.failure?.limit === true);
  const unknown = useStore(client, (s) => selectMessage(s, messageId)?.failure?.unknown === true);
  const text = useStore(client, (s) => joinBlocks(s, messageId));
  const request = useStore(client, (s) => requestBefore(s, messageId));
  const tools = useStore(client, (s) => ranTools(s, messageId));
  const details = failureText(config.failures, { reason, text, ranTools: tools });
  const raw = reason ?? text;
  // The session cannot take another prompt, so Retry would only fail again: it offers the way out the blocked card does.
  const stuck = blocked || (unknown && tools);
  return (
    <div className={`flex flex-col ${gap}`}>
      <div className={`flex flex-row ${gap}`}>
        <span className="text-danger">{theme.icons.danger}</span>
        <span className={`${theme.typography.strong} text-danger`}>
          {blocked
            ? t.blockedTitle
            : limit
              ? t.limitTitle
              : refused
                ? t.refusedTitle
                : t.failedTitle}
        </span>
      </div>
      {details !== "" && <p className="break-words text-ink">{details}</p>}
      <div className={`flex flex-row flex-wrap ${gap}`}>
        {stuck && t.newSessionLabel !== "" && (
          <Button
            testId="failed-new-session"
            size="compact"
            variant="primary"
            label={t.newSessionLabel}
            onPress={() => void actions.run("session.new")}
          />
        )}
        {stuck && config.fork.blockedLabel !== "" && (
          <Button
            testId="failed-fork"
            size="compact"
            variant="secondary"
            label={config.fork.blockedLabel}
            onPress={() => void actions.run("session.fork")}
          />
        )}
        {limit && t.continueLabel !== "" && (
          <Button
            testId="failed-continue"
            size="compact"
            variant="primary"
            label={t.continueLabel}
            onPress={() => void actions.run("session.send", config.runtime.continueText)}
          />
        )}
        {!stuck && !limit && request !== undefined && request !== "" && t.retryLabel !== "" && (
          <Button
            testId="failed-retry"
            size="compact"
            variant="primary"
            label={t.retryLabel}
            onPress={() => void actions.run("session.send", request)}
          />
        )}
        {details !== "" && t.copyDetailsLabel !== "" && (
          <Button
            testId="failed-copy"
            size="compact"
            variant="secondary"
            label={t.copyDetailsLabel}
            onPress={() => copy(raw)}
          />
        )}
      </div>
    </div>
  );
}
