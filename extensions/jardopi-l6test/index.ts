/**
 * jardopi-l6test — L6 first-party identity self-test after Pi upgrades.
 *
 * L6 (present as the provider's OFFICIAL client on subscription-OAuth requests,
 * never as `jardopi`) is the most security-sensitive law, and a Pi upgrade can
 * silently break header shaping — the exact bug where a hardcoded
 * `claude-code/2.1.97` drifted stale after a Pi bump. This extension arms on a
 * detected Pi version change OR a capability-fingerprint drift (the fingerprint
 * also arms when `pi` is off PATH and the version reads
 * "unknown") and then passively observes the ACTUAL outgoing identity headers at
 * two seams — Pi's `before_provider_headers` event for providers shaped through
 * Pi's pipeline, and core's identity witness for providers whose extension
 * injects headers inside its own SDK client below that event (anthropic) —
 * real observations, not a copy of the provider extensions' shaping code, which
 * L1 forbids importing. It fails loud (a `warning` notify + an audit entry) when
 * a provider's resolved user-agent is absent, off-shape, unobservable at its
 * seam, or leaks `jardopi` / `pi-coding-agent`; it stays silent when identity is
 * intact.
 *
 * `reference.ts` holds the independent known-good first-party UA table and the
 * pure verdict; `selftest.ts` the version-change trigger, live observation, and
 * fail-loud path. No tool on the model surface (L2), state under `~/.pi` (L3),
 * deterministic and zero-LLM.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { installL6SelfTest } from "./selftest.ts";

export default function (pi: ExtensionAPI): void {
  installL6SelfTest(pi);
}
