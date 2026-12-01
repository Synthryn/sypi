/** Time zone used when neither the setting nor the machine names a usable one. */
export const FALLBACK_ZONE = "America/New_York";

export interface Sky {
  readonly celestial: "auto" | "sun" | "moon";
  readonly timeZone: string;
  readonly nightStartHour: number;
  readonly nightEndHour: number;
}

function usable(zone: string | undefined): zone is string {
  if (zone === undefined || zone === "") return false;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
}

/** The zone that decides day or night: the setting, else the machine's, else New York. */
export function skyZone(setting: string): string {
  const machine = ((): string | undefined => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return undefined;
    }
  })();
  return [setting, machine, process.env["TZ"]].find(usable) ?? FALLBACK_ZONE;
}

/** What hangs over the mountains at `now`: forced by the setting, else the moon from the night's start hour to its end hour in the zone. */
export function celestialAt(sky: Sky, now: Date = new Date()): "sun" | "moon" {
  if (sky.celestial !== "auto") return sky.celestial;
  const hour = Number(
    new Intl.DateTimeFormat("en-US", {
      timeZone: skyZone(sky.timeZone),
      hour: "numeric",
      hourCycle: "h23",
    }).format(now),
  );
  const { nightStartHour: from, nightEndHour: to } = sky;
  if (from === to) return "sun";
  const night = from < to ? hour >= from && hour < to : hour >= from || hour < to;
  return night ? "moon" : "sun";
}
