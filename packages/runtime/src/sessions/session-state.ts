import type { ControlObject } from "../../../protocol/src/session-contract.ts";
import type { ResolvedProfile } from "../profiles/resolve.ts";

/** A model chosen for one session over its home profile's binding; references only, never a credential. */
export interface SessionModel {
  readonly credentialReference: string;
  readonly modelReference: string;
  /** The JSON text of the model controls (effort/thinking), absent when none were set. */
  readonly modelControls?: string;
}

/** What one session owns apart from its home profile; persisted with the session's home record. */
export interface SessionState {
  readonly version: 1;
  readonly model?: SessionModel;
  /** The directory the session first did work in; absent until then. */
  readonly cwd?: string;
  /** Started while the person's `session.private` was on: kept out of every search over past sessions. */
  readonly private?: true;
}

const text = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= limit && !value.includes("\0");

/** A damaged record reads as an empty state so one session can never make the runtime unopenable. */
export function parseSessionState(json: string | undefined): SessionState {
  if (json === undefined) return { version: 1 };
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return { version: 1 };
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) return { version: 1 };
  const record = value as Record<string, unknown>;
  if (record["version"] !== 1) return { version: 1 };
  const cwd = record["cwd"];
  const model = parseModel(record["model"]);
  return {
    version: 1,
    ...(model === undefined ? {} : { model }),
    ...(text(cwd, 4096) ? { cwd } : {}),
    ...(record["private"] === true ? { private: true as const } : {}),
  };
}

function parseModel(model: unknown): SessionModel | undefined {
  if (model === null || typeof model !== "object" || Array.isArray(model)) return undefined;
  const { credentialReference, modelReference, modelControls } = model as Record<string, unknown>;
  return text(credentialReference, 256) &&
    text(modelReference, 256) &&
    (modelControls === undefined || text(modelControls, 2048))
    ? {
        credentialReference,
        modelReference,
        ...(modelControls === undefined ? {} : { modelControls }),
      }
    : undefined;
}

/**
 * The profile as one of its sessions sees it: the session's model replaces the profile's binding.
 * Applied in one step where work is admitted, so a later change to either leaves admitted work alone.
 */
export function withSessionModel(
  profile: ResolvedProfile,
  model: SessionModel | undefined,
): ResolvedProfile {
  if (model === undefined) return profile;
  const values: Record<string, ControlObject[string]> = {
    ...profile.sections.authReferences.values,
    credentialReference: model.credentialReference,
    modelReference: model.modelReference,
  };
  // The profile's provider choice names the profile's own binding, not this one.
  delete values["providerChoice"];
  if (model.modelControls === undefined) delete values["modelControls"];
  else values["modelControls"] = model.modelControls;
  return {
    ...profile,
    sections: {
      ...profile.sections,
      authReferences: { ...profile.sections.authReferences, values },
    },
  };
}
