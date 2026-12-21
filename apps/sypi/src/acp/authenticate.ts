import {
  INTERNAL_ERROR,
  INVALID_PARAMS,
  RpcError,
} from "../../../../packages/runtime/src/acp/rpc.ts";
import type { RuntimeSession } from "../runtime/connect-shared.ts";
import { startLogin } from "../runtime/login-core.ts";
import { TERMINAL_LOGIN_ID } from "./session-state.ts";

/** Sign in by device code: the code goes to the client as `authenticate/challenge`, the reply waits for approval. */
export async function authenticate(
  session: RuntimeSession,
  peer: { notify(method: string, params: unknown): void },
  params: Record<string, unknown>,
): Promise<unknown> {
  const methodId = params["methodId"];
  if (typeof methodId !== "string") throw new RpcError(INVALID_PARAMS, "methodId is required");
  // The editor ran `sypi --login` itself; the sign-in is already stored by the time it asks.
  if (methodId === TERMINAL_LOGIN_ID) return {};
  const started = await startLogin(session.models, { provider: methodId });
  if (!started.ok) throw new RpcError(INTERNAL_ERROR, started.reason);
  if (started.signedIn) return {};
  peer.notify("authenticate/challenge", {
    methodId,
    url: started.challenge.url,
    userCode: started.challenge.userCode,
  });
  const finished = await session.models.finish(started.challenge.loginId, "");
  if (!finished.ok) throw new RpcError(INTERNAL_ERROR, finished.reason);
  return {};
}

/** What the shared session commands need of the ACP connection: events go to the client as `sypi/event`. */
export const rpcState = (
  peer: { notify(method: string, params: unknown): void },
  busy: () => boolean,
  switched: () => void,
) => ({
  busy,
  switched,
  emit: (event: Record<string, unknown>) => peer.notify("sypi/event", event),
});
