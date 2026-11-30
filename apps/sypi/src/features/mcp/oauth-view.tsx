import type { ReactElement } from "react";
import type { McpServerView } from "../../runtime/mcp.ts";
import { useStore } from "../../state/store.ts";
import { useEnvironment } from "../../theme/context.tsx";
import { Btn, Field, Row } from "../extensions/kit.tsx";
import { useCopy } from "../tool-cards/copy.ts";
import type { Mcp } from "./model.ts";
import { fill } from "../../text/template.ts";

/** Who is signed in to a remote server, or that the sign-in lapsed; nothing when there is none. */
export function SignInStatus({ server }: { readonly server: McpServerView }): ReactElement | null {
  const { config } = useEnvironment();
  const labels = config.mcp;
  const oauth = server.oauth;
  if (oauth?.state === "signed-in")
    return (
      <span className="text-success">
        {fill(labels.signedInAs, { account: oauth.account ?? "" })}
      </span>
    );
  if (oauth?.state === "expired")
    return <span className="text-warning">{labels.expiredLabel}</span>;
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
    <Btn label={labels.signOutLabel} onClick={() => void mcp.signOut(server.id)} />
  ) : (
    <Btn label={labels.signInLabel} onClick={() => void mcp.signIn.start(server.id)} />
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
        state.error === undefined && <span className="text-subtle">{labels.waitingLabel}</span>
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
          <Row>
            <Btn
              label={labels.copyAddress}
              onClick={() => {
                copy(signIn.url);
                mcp.signIn.markCopied();
              }}
            />
            {state.copied && <span className="text-success">{labels.copied}</span>}
          </Row>
          {signIn.callbackListening && (
            <span className="text-subtle">
              {state.phase === "exchanging" ? labels.exchangingLabel : labels.waitingLabel}
            </span>
          )}
          <Row>
            <Field
              autoFocus
              placeholder={labels.pasteHint}
              value={state.code}
              onChange={(code) => mcp.signIn.setCode(code)}
            />
            <Btn accent label={labels.finishLabel} onClick={() => void mcp.signIn.finish()} />
          </Row>
        </>
      )}
      {state.error !== undefined && (
        <span className="text-danger">{fill(labels.signInFailed, { error: state.error })}</span>
      )}
      <Row>
        <Btn label={labels.cancelLabel} onClick={() => void mcp.signIn.cancel()} />
      </Row>
    </div>
  );
}
