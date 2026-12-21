/** The tuning keys a running runtime takes again when the settings change: the base prompt and the job limits. */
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
] as const;

/** The live keys a tuning record holds, as a policy field. */
export function liveTuningOf(tuning: Readonly<Record<string, unknown>>) {
  return Object.fromEntries(
    LIVE_TUNING_KEYS.flatMap((key) => {
      const value = tuning[key];
      return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
        ? [[key, value]]
        : [];
    }),
  );
}
