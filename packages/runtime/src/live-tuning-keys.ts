/** The tuning keys a running runtime takes again when the settings change: base prompt, job limits, skill folders. */
export const LIVE_TUNING_KEYS = [
  "basePrompt",
  "maxRunningJobs",
  "jobOutputBytes",
  "jobDeadlineMinutes",
  "stopJobsWithRun",
  "autoDeliverJobs",
  "autoBackgroundSeconds",
  "jobWatchMaxLines",
  "jobWatchIntervalSeconds",
  "skillFolders",
] as const;

type LiveValue = string | number | boolean | readonly string[];

const isLive = (value: unknown): value is LiveValue =>
  typeof value === "string" ||
  typeof value === "number" ||
  typeof value === "boolean" ||
  (Array.isArray(value) && value.every((item) => typeof item === "string"));

/** The live keys a tuning record holds, as a policy field. */
export function liveTuningOf(tuning: Readonly<Record<string, unknown>>): Record<string, LiveValue> {
  return Object.fromEntries(
    LIVE_TUNING_KEYS.flatMap((key) => {
      const value = tuning[key];
      return isLive(value) ? [[key, value]] : [];
    }),
  );
}
