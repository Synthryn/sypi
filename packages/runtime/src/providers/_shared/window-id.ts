/** Slug for a window of this length (`5h`, `7d`, `90m`); null when the length is unknown. */
export function windowId(minutes: number | null): string | null {
  if (minutes === null || !Number.isSafeInteger(minutes) || minutes <= 0) return null;
  if (minutes % 1440 === 0) return `${minutes / 1440}d`;
  return minutes % 60 === 0 ? `${minutes / 60}h` : `${minutes}m`;
}
