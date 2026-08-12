import { basename } from "node:path";
import { readNotifyConfig } from "./config.js";
import { formatDuration, localNotifyCandidates, sanitizeLine } from "./platform.js";

const EXEC_TIMEOUT_MS = 5000;

export function buildNotification(cwd, elapsedMilliseconds, environment) {
  const project = sanitizeLine(basename(cwd), 60) || "session";
  const notification = {
    title: "SyPi turn finished",
    body: `${project} - ${formatDuration(elapsedMilliseconds)}`,
  };
  const pane = environment.TMUX_PANE;
  if (
    environment.TMUX !== undefined &&
    environment.TMUX !== "" &&
    pane !== undefined &&
    pane !== ""
  ) {
    notification.tmuxPane = pane;
  }
  return notification;
}

function registerNotifySettings(api) {
  if (typeof api.registerSettingsRow !== "function") return;
  const settings = () =>
    readNotifyConfig({
      readScopedSettings: (name) => api.readRegistrationScopedSettings(name),
      ui: { notify: () => undefined },
    });
  api.registerSettingsRow({
    id: "extension-notify-enabled",
    tab: "integrations",
    group: "desktop notifications",
    label: "desktop notifications",
    description: "notify when a long-running turn finishes",
    currentValue: () => String(settings().enabled),
    values: ["false", "true"],
    change: (value, ctx) => {
      ctx.updateScopedSettings("notify", (current) => ({ ...current, enabled: value === "true" }));
    },
  });
  api.registerSettingsRow({
    id: "extension-notify-minimum-duration",
    tab: "integrations",
    group: "desktop notifications",
    label: "notification threshold",
    description: "minimum turn duration before a desktop notification is sent",
    currentValue: () => String(settings().minSeconds),
    values: [...new Set([0, 15, 30, 60, 120, settings().minSeconds].map(String))],
    change: (value, ctx) => {
      const minSeconds = Number(value);
      if (!Number.isFinite(minSeconds) || minSeconds < 0) return;
      ctx.updateScopedSettings("notify", (current) => ({ ...current, minSeconds }));
    },
  });
}

async function deliver(exec, platform, notification) {
  for (const candidate of localNotifyCandidates(platform, notification)) {
    try {
      const result = await exec(candidate.command, candidate.args, { timeout: EXEC_TIMEOUT_MS });
      if (result.code === 0) return;
    } catch {
      // Try the next declared platform tool; notification remains best-effort.
    }
  }
}

export function registerNotify(api, options = {}) {
  registerNotifySettings(api);
  const now = options.now ?? Date.now;
  const platform = options.platform ?? process.platform;
  const environment = options.environment ?? process.env;
  const exec = options.exec ?? ((command, args, config) => api.exec(command, args, config));
  const starts = new Map();

  api.on("turn_start", (event) => {
    starts.set(event.turnIndex, now());
  });

  api.on("turn_end", async (event, ctx) => {
    const start = starts.get(event.turnIndex);
    starts.delete(event.turnIndex);
    if (!ctx.hasUI || start === undefined) return;

    const config = readNotifyConfig(ctx);
    if (!config.enabled) return;
    const elapsedMilliseconds = now() - start;
    if (elapsedMilliseconds < config.minSeconds * 1000) return;

    await deliver(exec, platform, buildNotification(ctx.cwd, elapsedMilliseconds, environment));
  });
}

export default function notifyExtension(api) {
  registerNotify(api);
}
