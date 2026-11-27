import type { ReactElement } from "react";
import type { ClientStore } from "../../state/client-store.ts";
import { selectMessage, selectSessionUi } from "../../state/selectors.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";

/** A question an installed package asked the model for the user: the runtime prefixes it with the package. */
export interface PackageRequest {
  readonly packageId: string;
  /** Set when the package delegated to a role (`/advisor ask` hands the question to the advisor role). */
  readonly role: string | undefined;
  readonly body: string;
}

const HEADER = /^\[Package [^\]/]+\/([^\];\]]+?)(?:; delegate ([^\]]+))?\]\n([\s\S]*)$/u;

export function packageRequest(text: string): PackageRequest | undefined {
  const found = HEADER.exec(text);
  return found?.[1] === undefined
    ? undefined
    : { packageId: found[1], role: found[2], body: found[3] ?? "" };
}

/**
 * The quiet line that stands for such a question: the host's own prompt is not something the user
 * said, so it is not a chat bubble. It unfolds to the text that was sent.
 */
export function PackageRequestLine({
  client,
  messageId,
  request,
}: {
  readonly client: ClientStore;
  readonly messageId: string;
  readonly request: PackageRequest;
}): ReactElement {
  const { theme, config } = useEnvironment();
  const t = config.transcript;
  const sessionId = useStore(client, (s) => selectMessage(s, messageId)?.sessionId);
  const toggled = useStore(
    client,
    (s) => sessionId !== undefined && messageId in selectSessionUi(s, sessionId).expanded,
  );
  const open = t.packageRequestCollapsed === toggled;
  const name =
    request.role === undefined ? request.packageId : `${request.packageId} · ${request.role}`;
  return (
    <div className="flex flex-col">
      <button
        className={`flex flex-row gap-1 ${theme.typography.chrome} text-subtle`}
        onClick={() => sessionId !== undefined && client.toggleExpanded(sessionId, messageId)}
      >
        <span>{open ? t.thinkingOpenGlyph : t.thinkingClosedGlyph}</span>
        {t.packageRequestLabel !== "" && <span>{t.packageRequestLabel}</span>}
        <span className={`${theme.typography.strong} text-ink`}>{name}</span>
      </button>
      {open && <p className="break-words text-subtle">{request.body}</p>}
    </div>
  );
}
