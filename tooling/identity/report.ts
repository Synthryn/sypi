/**
 * Joins the three sides together: what the registry says this project presents,
 * what the installed clients say, and what was recorded. Kept apart from
 * `check.ts` so the decision table stays pure and this side stays the only part
 * that touches the machine.
 */
import { checkFields, type IdentityFieldInput, type IdentityReport } from "./check.ts";
import { IDENTITY_REGISTRY, type IdentitySpec } from "./registry.ts";
import { readSamples, sampleKey, type SampleStore } from "./samples.ts";

/** Resolve every field of every identity into the comparison's inputs. */
export function collectInputs(
  registry: readonly IdentitySpec[] = IDENTITY_REGISTRY,
  samples: SampleStore = readSamples(),
): IdentityFieldInput[] {
  const inputs: IdentityFieldInput[] = [];
  for (const identity of registry) {
    for (const spec of identity.fields) {
      inputs.push({
        identity: identity.id,
        provider: identity.provider,
        field: spec.field,
        presented: spec.presented(),
        installed: spec.installed?.(),
        sample: samples[sampleKey(identity.id, spec.field)],
        noClientReason: spec.noClientReason,
      });
    }
  }
  return inputs;
}

export function buildReport(
  registry: readonly IdentitySpec[] = IDENTITY_REGISTRY,
  samples: SampleStore = readSamples(),
  now: number = Date.now(),
): IdentityReport {
  return checkFields(collectInputs(registry, samples), now);
}

/**
 * Repository-only inputs: presented literals against recorded observations.
 * Never calls an installed-client reader, so the same checkout gives the same
 * answer on any machine.
 */
export function collectGateInputs(
  registry: readonly IdentitySpec[] = IDENTITY_REGISTRY,
  samples: SampleStore = readSamples(),
): IdentityFieldInput[] {
  const inputs: IdentityFieldInput[] = [];
  for (const identity of registry) {
    for (const spec of identity.fields) {
      inputs.push({
        identity: identity.id,
        provider: identity.provider,
        field: spec.field,
        presented: spec.presented(),
        installed: undefined,
        sample: samples[sampleKey(identity.id, spec.field)],
        noClientReason: spec.noClientReason,
      });
    }
  }
  return inputs;
}

/**
 * Deterministic report for the repository gate: fixed clock and no age limit,
 * so the only failing outcome is a presented value that moved against its pin.
 */
export function buildGateReport(
  registry: readonly IdentitySpec[] = IDENTITY_REGISTRY,
  samples: SampleStore = readSamples(),
): IdentityReport {
  return checkFields(collectGateInputs(registry, samples), 0, Number.POSITIVE_INFINITY);
}
