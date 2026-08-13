import { json, parseRequestJson } from "./http.js";
import { matches, SettingsSchema } from "./protocol.js";
export function handleSettingsRoute(host, response, body) {
  const value = parseRequestJson(body, response, "invalid settings");
  if (value === undefined) return;
  if (!matches(SettingsSchema, value)) {
    json(response, 400, { error: "invalid settings" });
    return;
  }
  const previous = host.store.settings();
  host.store.saveSettings(value);
  json(response, 200, {
    settings: value,
    restartRequired: previous.port !== value.port || previous.exposure !== value.exposure,
  });
}
