import type { ReactElement } from "react";
import type { McpServerView } from "../../runtime/mcp.ts";
import { useStore } from "../../state/store.ts";
import { fill } from "../../text/template.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Badge, Button, Loading, Notice, Row } from "../../ui/index.ts";
import { Field } from "../extensions/kit.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import type { Mcp } from "./model.ts";

/** Who is signed in to a remote server, or that the sign-in lapsed; nothing when there is none. */
export function SignInStatus({ server }: { readonly server: McpServerView }): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.mcp;
  const oauth = server.oauth;
  if (oauth?.state === "signed-in")
    return (
      <Badge tone="success">{fill(labels.signedInAs, { account: oauth.account ?? "" })}</Badge>
    );
  if (oauth?.state === "expired") return <Badge tone="warning">{labels.expiredLabel}</Badge>;
  return null;
}

/** Sign in (or again, once expired) and Sign out, for a remote server. */
export function SignInButtons({
  mcp,
  server,
}: {
  readonly mcp: Mcp;
  readonly server: McpServerView;
}): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.mcp;
  if (server.transport.kind !== "remote") return null;
  return server.oauth?.state === "signed-in" ? (
    <Button
      size="compact"
      variant="secondary"
      label={labels.signOutLabel}
      onPress={() => void mcp.signOut(server.id)}
    />
  ) : (
    <Button
      size="compact"
      variant="secondary"
      label={labels.signInLabel}
      onPress={() => void mcp.signIn.start(server.id)}
    />
  );
}

/**
 * The sign-in under way for this server: who it goes to and what it asks, the address to open, and
 * a field for the code when the browser cannot call back (a remote shell).
 */
export function SignInPanel({
  mcp,
  server,
}: {
  readonly mcp: Mcp;
  readonly server: McpServerView;
}): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.mcp;
  const copy = useCopy();
  const state = useStore(mcp.signIn.state, (s) => s);
  if (state === undefined || state.serverId !== server.id) return null;
  const { signIn } = state;
  return (
    <div className="flex flex-col">
      {signIn === undefined ? (
        state.error === undefined && <Loading label={labels.waitingLabel} className="py-0" />
      ) : (
        <>
          <span className="text-ink break-words">
            {fill(labels.consentText, {
              name: server.name,
              origin: signIn.authorizationOrigin,
            })}
          </span>
          {config.mcp.showScopes && signIn.scope !== undefined && (
            <span className="text-subtle break-words">
              {fill(labels.scopeText, { scope: signIn.scope })}
            </span>
          )}
          <span className="text-subtle">{labels.addressLabel}</span>
          <span className="text-accent break-all">{signIn.url}</span>
          <Row wrap gap={1}>
            <Button
              size="compact"
              variant="secondary"
              label={labels.copyAddress}
              onPress={() => {
                copy(signIn.url);
                mcp.signIn.markCopied();
              }}
            />
            {state.copied && <Badge tone="success">{labels.copied}</Badge>}
          </Row>
          {signIn.callbackListening && (
            <Loading
              label={state.phase === "exchanging" ? labels.exchangingLabel : labels.waitingLabel}
              className="py-0"
            />
          )}
          <Row wrap gap={1}>
            <Field
              autoFocus
              placeholder={labels.pasteHint}
              value={state.code}
              onChange={(code) => mcp.signIn.setCode(code)}
            />
            <Button
              size="compact"
              variant="primary"
              label={labels.finishLabel}
              onPress={() => void mcp.signIn.finish()}
            />
          </Row>
        </>
      )}
      {state.error !== undefined && (
        <Notice tone="danger">{fill(labels.signInFailed, { error: state.error })}</Notice>
      )}
      <Row wrap gap={1}>
        <Button
          size="compact"
          variant="secondary"
          label={labels.cancelLabel}
          onPress={() => void mcp.signIn.cancel()}
        />
      </Row>
    </div>
  );
}
