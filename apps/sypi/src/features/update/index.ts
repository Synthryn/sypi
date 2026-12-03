import { SETTINGS } from "../../config/definitions.ts";
import { updateDefinitions } from "../../config/domains/update.ts";
import type { SettingDefinition } from "../../config/registry.ts";
import type { Settings } from "../../config/settings.ts";
import type { Feature } from "../feature.ts";
import { showToast } from "../toasts/hub.ts";
import {
  TAGS_URL,
  UPGRADE_COMMAND,
  changelogStep,
  checkDue,
  compareVersions,
  newestTag,
  releaseUrl,
  tagNames,
} from "./decide.ts";
import { installedVersion } from "./version.ts";

const STARTUP_DELAY_MS = 3000;
const REQUEST_TIMEOUT_MS = 4000;

/** Reads `privacy.offline` by id: the setting belongs to another change, and is off when absent. */
const offlineSetting = SETTINGS.get("privacy.offline");

/**
 * Two quiet startup toasts. After SyPi was updated to a different version: one toast with the
 * release notes address (`startup.changelog`). At most once a day: a look at the release server's
 * tag list (`update.check`, `update.channel`); a newer version gets a toast naming the command to
 * upgrade by hand. Nothing is downloaded or installed, a failed look is silent, and offline mode
 * (`privacy.offline`) skips it. Both stamps live in settings, so no new store exists.
 */
export function updateFeature(deps: {
  readonly settings: Settings;
  readonly version?: string;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly delayMs?: number;
}): Feature {
  const { settings } = deps;
  const remember = <T>(definition: SettingDefinition<T>, value: T): void => {
    if (!settings.set(definition, value, "global").ok) settings.set(definition, value, "live");
  };
  return {
    id: "update",
    install({ app, config }) {
      const installed = deps.version ?? installedVersion();
      const now = deps.now ?? Date.now;
      const run = async (): Promise<void> => {
        const { check, channel, changelog } = config.get().update;
        const step = changelogStep({
          mode: changelog,
          lastVersion: settings.get(updateDefinitions.lastVersion),
          installed,
        });
        if (step !== "none") remember(updateDefinitions.lastVersion, installed);
        if (step === "show") {
          showToast(app, {
            tone: "info",
            title: `SyPi ${installed}`,
            text: `Updated. Release notes: ${releaseUrl(`v${installed}`)}`,
            durationMs: 12000,
          });
        }
        const offline = offlineSetting !== undefined && settings.get(offlineSetting) === true;
        if (
          !checkDue({
            enabled: check,
            offline,
            lastCheck: settings.get(updateDefinitions.lastCheck),
            now: now(),
          })
        )
          return;
        remember(updateDefinitions.lastCheck, now());
        try {
          const response = await (deps.fetch ?? fetch)(TAGS_URL, {
            headers: { accept: "application/json" },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          });
          if (!response.ok) return;
          const newest = newestTag(tagNames(await response.json()), channel);
          if (newest === undefined || compareVersions(newest, installed) !== 1) return;
          showToast(app, {
            tone: "info",
            title: "A new version is available",
            text: `${newest} (you have ${installed}). In your SyPi checkout run: ${UPGRADE_COMMAND}\n${releaseUrl(newest)}`,
            durationMs: 0,
          });
        } catch {
          // A failed look is silent: the next day tries again.
        }
      };
      const timer = setTimeout(() => void run(), deps.delayMs ?? STARTUP_DELAY_MS);
      timer.unref();
      return () => clearTimeout(timer);
    },
  };
}
