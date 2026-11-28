import { DEFERRED } from "./deferred.ts";
import type { Feature } from "./feature.ts";
import { FIRST_SCREEN } from "./index.ts";

/** Every built-in feature, for harnesses that install the whole set at once. */
export const FEATURES: readonly Feature[] = [...FIRST_SCREEN, ...DEFERRED];
