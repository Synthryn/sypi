import type { ServerResponse } from "node:http";
import { json, parseRequestJson } from "./http.ts";
import { matches, SettingsSchema } from "./protocol.ts";
import type { RemoteRouteHost } from "./server-types.ts";

export function handleSettingsRoute(
  host: RemoteRouteHost,
  response: ServerResponse,
  body: Uint8Array,
): void {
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
