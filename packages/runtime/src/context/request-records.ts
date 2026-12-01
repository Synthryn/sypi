import type { ClientSubmitResult } from "../sessions/client-submit.ts";
import type { ControlValue, ControlObject } from "../../../protocol/src/session-contract.ts";
import type { ConversationRecord } from "../storage/journal.ts";
import { reflectsSelectedCredential } from "../providers/_shared/safe-progress.ts";

export type AdmittedSubmission = NonNullable<ClientSubmitResult["admitted"]>;

export function scopeOf(admitted: AdmittedSubmission) {
  const { admission } = admitted;
  return {
    ...admission.scope,
    profileId: admission.profileId,
  };
}

export const USER_RECORD_ID = "admitted-user-message";

export class ProviderRequestContextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderRequestContextError";
  }
}

export function isObject(value: ControlValue | undefined): value is ControlObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function recordText(record: ConversationRecord): string {
  if (
    !isObject(record.content) ||
    Object.keys(record.content).length !== 1 ||
    !Object.hasOwn(record.content, "text") ||
    typeof record.content["text"] !== "string"
  ) {
    throw new ProviderRequestContextError(
      "Saved conversation contains media or unsupported content this provider cannot project safely; start a new session rather than dropping it.",
    );
  }
  return record.content["text"];
}

export function sameBinding(
  record: ConversationRecord,
  providerId: string,
  accountBindingId: string,
): boolean {
  return (
    record.provider?.providerId === providerId &&
    record.provider.accountBindingId === accountBindingId
  );
}

export function containsControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

export function contextUnavailable(): ProviderRequestContextError {
  return new ProviderRequestContextError(
    "Saved conversation includes provider-specific history from another provider, account, model, or provider settings. Continue with its original binding, or start a new session; no history was retagged or omitted.",
  );
}

export function checkCredential(value: ControlValue, apiKey: string): void {
  if (apiKey === "") return;

  const message =
    "Saved request context contains the selected provider credential and was not sent. Review the saved conversation or start a new session.";
  const serialized = JSON.stringify(value);
  if (reflectsSelectedCredential(serialized, apiKey)) {
    throw new ProviderRequestContextError(message);
  }
  if (serialized === undefined) return;

  const containsCredential = (current: ControlValue): boolean => {
    if (typeof current === "string") return reflectsSelectedCredential(current, apiKey);
    if (Array.isArray(current)) return current.some(containsCredential);
    if (current !== null && typeof current === "object") {
      return Object.entries(current).some(
        ([key, child]) =>
          child !== undefined &&
          (reflectsSelectedCredential(key, apiKey) || containsCredential(child)),
      );
    }
    return false;
  };
  if (containsCredential(JSON.parse(serialized) as ControlValue)) {
    throw new ProviderRequestContextError(message);
  }
}
