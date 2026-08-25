import type { ServerResponse } from "node:http";
import { json, parseRequestJson } from "./http.ts";
import { matches, SettingsSchema } from "./protocol.ts";
import type { RemoteRouteHost } from "./server-types.ts";
import { canAdministerRemote, type ApprovalRule } from "./store.ts";

function sameRules(left: readonly ApprovalRule[], right: readonly ApprovalRule[]): boolean {
  return (
    left.length === right.length &&
    left.every((rule, index) => {
      const candidate = right[index];
      return (
        candidate !== undefined &&
        rule.id === candidate.id &&
        rule.agent === candidate.agent &&
        rule.contains === candidate.contains &&
        rule.action === candidate.action
      );
    })
  );
}

export function handleSettingsRoute(
  host: RemoteRouteHost,
  response: ServerResponse,
  body: Uint8Array,
  deviceId: string,
): void {
  const value = parseRequestJson(body, response, "invalid settings");
  if (value === undefined) return;
  if (!matches(SettingsSchema, value)) {
    json(response, 400, { error: "invalid settings" });
    return;
  }
  const previous = host.store.settings();
  const changesAdministrativeSettings =
    previous.port !== value.port ||
    previous.exposure !== value.exposure ||
    !sameRules(previous.approvalRules, value.approvalRules);
  const device = host.store.devices().find((candidate) => candidate.id === deviceId);
  if (changesAdministrativeSettings && !canAdministerRemote(device)) {
    json(response, 403, { error: "remote: owner or admin required" });
    return;
  }
  host.store.saveSettings(value);
  json(response, 200, {
    settings: value,
    restartRequired: previous.port !== value.port || previous.exposure !== value.exposure,
  });
}
