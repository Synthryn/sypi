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
