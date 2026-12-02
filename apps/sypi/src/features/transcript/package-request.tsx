import type { ReactElement } from "react";
import type { ClientState, ClientStore } from "../../state/client-store.ts";
import { selectBlock, selectMessage, selectSessionUi } from "../../state/selectors.ts";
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
 * True for the model's answer to a package's question: the package shows its own outcome, so the raw
 * reply (often JSON meant for the package) is not chat. A failed answer stays, so the failure shows.
 */
export function isPackageReply(state: ClientState, messageId: string): boolean {
  const message = selectMessage(state, messageId);
  const ids = state.entities.sessions[message?.sessionId ?? ""]?.messageIds;
  return repliesToPackage(state, messageId, ids?.[(ids?.indexOf(messageId) ?? 0) - 1]);
}

/** `isPackageReply` for a caller that already knows the message just before `messageId`. */
export function repliesToPackage(
  state: ClientState,
  messageId: string,
  before: string | undefined,
): boolean {
  const message = selectMessage(state, messageId);
  const asked = selectMessage(state, before ?? "");
  if (message?.role !== "assistant" || message.failure !== undefined || asked?.role !== "user") {
    return false;
  }
  const text = asked.blockIds.map((id) => selectBlock(state, id)?.text ?? "").join("\n");
  return packageRequest(text) !== undefined;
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
        data-testid={`package-request-${messageId}`}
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
