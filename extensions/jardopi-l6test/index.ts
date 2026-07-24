/**
 * jardopi-l6test — L6 first-party identity self-test after Pi upgrades.
 *
 * L6 requires every subscription-OAuth request present as the provider's
 * OFFICIAL client, never `jardopi` — a Pi upgrade can silently break header
 * shaping (a hardcoded `claude-code/2.1.97` once drifted stale this way). The
 * test arms on a Pi version change OR a capability-fingerprint drift (the
 * fingerprint also arms when `pi` is off PATH and version reads "unknown"),
 * then observes the ACTUAL outgoing identity headers at two seams: Pi's
 * `before_provider_headers` event for providers shaped through Pi's pipeline,
 * and core's identity witness for providers that inject headers inside their
 * own SDK client below that event (anthropic) — real observations, never a
 * copy of the provider extensions' own shaping code. It fails loud (a
 * `warning` notify + audit entry) when a resolved user-agent is absent,
 * off-shape, unobservable, or leaks `jardopi` / `pi-coding-agent`; stays
 * silent when identity is intact.
 *
 * `reference.ts` holds the known-good UA table and the pure verdict;
 * `selftest.ts` the version-change trigger, live observation, and fail-loud
 * path.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installL6SelfTest } from "./selftest.ts";

export default function (pi: ExtensionAPI): void {
  installL6SelfTest(pi);
}
