import { sha256Text } from "@sytui/spec";
import { UNICODE_SOURCE_HASHES } from "./unicode-data.ts";
import type { UnicodeProfile, UnicodeProfileId } from "./unicode-types.ts";

const TAB_SIZE = 4;

const PROFILE_BASES = {
  "sytui-unicode-17-narrow-v1": {
    id: "sytui-unicode-17-narrow-v1",
    unicodeVersion: "17.0.0",
    graphemeRevision: "47",
    lineBreakRevision: "55",
    eastAsianWidthRevision: "44",
    ambiguousWidth: 1,
    tabSize: TAB_SIZE,
    sourceHashes: UNICODE_SOURCE_HASHES,
  },
  "sytui-unicode-17-cjk-wide-v1": {
    id: "sytui-unicode-17-cjk-wide-v1",
    unicodeVersion: "17.0.0",
    graphemeRevision: "47",
    lineBreakRevision: "55",
    eastAsianWidthRevision: "44",
    ambiguousWidth: 2,
    tabSize: TAB_SIZE,
    sourceHashes: UNICODE_SOURCE_HASHES,
  },
} as const;

function createProfile(base: (typeof PROFILE_BASES)[UnicodeProfileId]): UnicodeProfile {
  const canonical = JSON.stringify(base);
  return Object.freeze({ ...base, hash: sha256Text(canonical) });
}

const PROFILE_VALUES: Record<UnicodeProfileId, UnicodeProfile> = {
  "sytui-unicode-17-narrow-v1": createProfile(PROFILE_BASES["sytui-unicode-17-narrow-v1"]),
  "sytui-unicode-17-cjk-wide-v1": createProfile(PROFILE_BASES["sytui-unicode-17-cjk-wide-v1"]),
};

export const UNICODE_PROFILES: Readonly<Record<UnicodeProfileId, UnicodeProfile>> =
  Object.freeze(PROFILE_VALUES);

export function getUnicodeProfile(
  id: UnicodeProfileId = "sytui-unicode-17-narrow-v1",
): UnicodeProfile {
  const profile = UNICODE_PROFILES[id];
  if (profile === undefined) throw new RangeError(`unknown Unicode profile: ${id}`);
  return profile;
}
