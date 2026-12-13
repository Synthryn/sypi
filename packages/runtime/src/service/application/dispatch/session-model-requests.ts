import { withModelControls, providerFamily } from "../../../providers/_shared/model-controls.ts";
import {
  validateModelControls,
  type ModelControls,
} from "../../../../../protocol/src/model-controls.ts";
import {
  objectParamsWithOptional,
  objectParams,
  identifier,
  rpcError,
  response,
} from "../rpc-frames.ts";
import { providerBindingForReferences } from "../provider-binding.ts";
import { prewarmSession } from "../prewarm.ts";
import { setSessionModel } from "../session-home.ts";
import type { RuntimeContext } from "../context.ts";
import { type DispatchRequest, type DispatchResult, UNHANDLED } from "./request.ts";

/** A mid-session model change belongs to the session; the profile's default changes only on request. */
export async function handleSessionModelRequest(
  ctx: RuntimeContext,
  { call, connectionId }: DispatchRequest,
): Promise<DispatchResult> {
  if (
    call.method !== "client.session.model.select" &&
    call.method !== "client.session.model.default"
  )
    return UNHANDLED;
  const selecting = call.method === "client.session.model.select";
  const params = selecting
    ? objectParamsWithOptional(
        call.params,
        ["sessionId", "credentialReference", "modelReference"],
        ["controls"],
      )
    : objectParams(call.params, ["sessionId"]);
  if (!params || !identifier(params["sessionId"]))
    return rpcError(call, -32602, "invalid session model request");
  const session = ctx.windowOf(connectionId).session;
  if (session.identity.sessionId !== params["sessionId"])
    return rpcError(call, -32004, "session is not open");
  const snapshot = () =>
    ctx.snapshotFor(
      session,
      ctx.profileCatalog,
      ctx.views,
      ctx.providers,
      connectionId,
      ctx.pendingApprovalSnapshot(),
      ctx.activeStopSnapshot(),
    );
  if (selecting) {
    if (!identifier(params["credentialReference"]) || !identifier(params["modelReference"]))
      return rpcError(call, -32602, "invalid provider binding selection");
    const binding = providerBindingForReferences(
      params["credentialReference"],
      params["modelReference"],
      ctx.providers,
    );
    if (!binding) return rpcError(call, -32004, "provider binding is unavailable");
    let controls: ModelControls;
    try {
      controls = validateModelControls(
        providerFamily(binding),
        binding.selection.model,
        params["controls"] ?? {},
        binding.modelReasoning?.(binding.selection.model),
      );
      withModelControls(binding, controls);
    } catch {
      return rpcError(call, -32602, "Unsupported effort/thinking controls for selected model");
    }
    await setSessionModel(ctx, session, {
      credentialReference: params["credentialReference"],
      modelReference: params["modelReference"],
      ...(Object.keys(controls).length ? { modelControls: JSON.stringify(controls) } : {}),
    });
    prewarmSession(ctx, session);
    return response(call, snapshot());
  }
  const model = session.state.model;
  if (!model) return rpcError(call, -32004, "this session has no model of its own to save");
  const binding = providerBindingForReferences(
    model.credentialReference,
    model.modelReference,
    ctx.providers,
  );
  if (!binding) return rpcError(call, -32004, "provider binding is unavailable");
  const profileId = session.profile.id;
  ctx.profileCatalog.openDraft(connectionId, profileId);
  const controls = validateModelControls(
    providerFamily(binding),
    binding.selection.model,
    model.modelControls === undefined ? {} : JSON.parse(model.modelControls),
    binding.modelReasoning?.(binding.selection.model),
  );
  if (
    !ctx.applyBinding(
      connectionId,
      profileId,
      model.credentialReference,
      model.modelReference,
      binding,
      controls,
    )
  )
    return rpcError(call, -32004, "profile draft is unavailable");
  const saved = ctx.profileCatalog.saveDraft(connectionId, profileId);
  if (saved.status !== "saved")
    return rpcError(call, -32008, `the profile was not saved (${saved.status})`);
  await ctx.persistedProfileChanged();
  ctx.skillSettingsGeneration++;
  return response(call, snapshot());
}
