import { prewarmConnection } from "../../providers/connection-prewarm.ts";
import type { SessionContext } from "./runtime-state.ts";
import type { RuntimeContext } from "./context.ts";
import { providerBindingForReferences } from "./provider-binding.ts";

/** Warms the connection of the model `session` will answer with; off the caller's path, and only with the setting on. */
export function prewarmSession(ctx: RuntimeContext, session: SessionContext): void {
  if (ctx.requestTuning?.connectionPrewarm !== true) return;
  const own = session.state.model;
  const provider = own
    ? providerBindingForReferences(own.credentialReference, own.modelReference, ctx.providers)
    : ctx.providerForRole(
        ctx.profileCatalog.resolveSaved(session.profile.id),
        undefined,
        undefined,
        { key: session.identity.sessionId, peek: true },
      );
  if (provider) void prewarmConnection(provider);
}
