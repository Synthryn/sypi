import type { ModelsConfig } from "../../config/domains/models.ts";
import type { ModelsSource, ProviderEntry } from "../../runtime/models.ts";
import type { Store } from "../../state/create-store.ts";
import { fill } from "../../text/template.ts";
import type { LoginState } from "./login-state.ts";

/** Update and removal of a provider's own agent program from the sign-in sheet. */
export function createAgentMaintenance(input: {
  readonly state: Store<LoginState>;
  readonly patch: (next: Partial<LoginState>) => void;
  readonly finished: (message: string, signedIn?: boolean) => void;
  readonly deps: { readonly source: ModelsSource; readonly config: () => ModelsConfig };
}) {
  const { state, patch, finished, deps } = input;
  async function update(): Promise<void> {
    const { provider, busy } = state.get();
    if (provider === undefined || busy || !deps.source.agent) return;
    patch({ busy: true, error: undefined });
    const found = await deps.source.agent(provider, "status");
    const shown = found.ok ? await deps.source.agent(provider, "disclose") : found;
    if (!found.ok || !shown.ok) {
      patch({ busy: false, error: (!found.ok ? found : shown).reason });
    } else if (found.state === "installed" && shown.disclosure?.version === found.version) {
      patch({
        busy: false,
        message: fill(deps.config().agentCurrent, {
          provider: provider.label,
          version: found.version ?? "",
        }),
      });
    } else if (shown.disclosure === undefined) {
      patch({ busy: false, error: "the release could not be shown" });
    } else patch({ busy: false, install: shown.disclosure, updating: found.state === "installed" });
  }
  async function remove(): Promise<void> {
    const { provider, busy } = state.get();
    if (provider === undefined || busy || !deps.source.agent) return;
    patch({ busy: true, error: undefined });
    const result = await deps.source.agent(provider, "remove");
    if (result.ok) finished(fill(deps.config().agentRemoved, { provider: provider.label }));
    else patch({ busy: false, error: result.reason });
  }
  /** Signing out ends SyPi's account only; an agent provider's own Google sign-in is told apart. */
  async function signOut(credentialId: string, provider: ProviderEntry): Promise<void> {
    const result = await deps.source.signOut(credentialId);
    const { agentSignedOutDone, signedOutDone } = deps.config();
    const done = provider.flow === "agent" ? agentSignedOutDone : signedOutDone;
    if (result.ok) finished(fill(done, { provider: provider.label }));
    else patch({ stage: "done", error: result.reason });
  }
  return { update, remove, signOut };
}
