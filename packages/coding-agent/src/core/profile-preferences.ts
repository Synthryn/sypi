/** Profile-backed preferences shared by package-owned interactive surfaces. */
import type { Profile } from "./profile-schema.ts";

/** The profile's raw animation level, for motionLevel to coerce. */
export function motionSetting(profile: Profile | undefined): string | undefined {
  return profile?.ui?.motion;
}

/** The profile's raw transcript density, for densityLevel to coerce. */
export function densitySetting(profile: Profile | undefined): string | undefined {
  return profile?.ui?.density;
}

/** How far esc's abort reaches; anything except foreground is session-wide. */
export function abortReachSetting(profile: Profile | undefined): "session" | "foreground" {
  return profile?.ui?.abortReach === "foreground" ? "foreground" : "session";
}
