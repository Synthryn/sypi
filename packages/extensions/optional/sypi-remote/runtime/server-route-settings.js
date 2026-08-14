import { json, parseRequestJson } from "./http.js";
import { matches, SettingsSchema } from "./protocol.js";
import { canAdministerRemote } from "./store.js";
function sameRules(left, right) {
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
export function handleSettingsRoute(host, response, body, deviceId) {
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
