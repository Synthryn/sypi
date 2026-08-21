import { emptyEvidence, serializeLocalizationEvidence } from "./localization-evidence.ts";
import { countLayer, parseCases } from "./localization-cases.ts";
import { executePipeline } from "./localization-pipeline.ts";
import { observeCase } from "./localization-runner.ts";
import {
  EMPTY_COUNTS,
  type LocalizationEvidence,
  type LocalizationPipelineOptions,
  type LocalizationRun,
} from "./localization-types.ts";

export { LOCALIZATION_LAYERS } from "./localization-types.ts";
export type {
  LocalizationCase,
  LocalizationEncoder,
  LocalizationEncoderInput,
  LocalizationEvidence,
  LocalizationEvidenceStatus,
  LocalizationLayer,
  LocalizationObservation,
  LocalizationPipelineOptions,
  LocalizationPipelineSummary,
  LocalizationRun,
  LocalizationStage,
  LocalizationTransaction,
  LocalizationWriteReceipt,
  LocalizationWriter,
  LocalizationWriterInput,
} from "./localization-types.ts";

/** Build the deterministic baseline by running the public JSX and core pipeline. */
export function createLocalizationBaseline(
  options: LocalizationPipelineOptions = {},
): LocalizationEvidence {
  const pipeline = executePipeline(options);
  if (!pipeline.ok) throw new Error(`localization pipeline unavailable: ${pipeline.error}`);
  return pipeline.value.evidence;
}

export { serializeLocalizationEvidence };

/**
 * Run bounded, defect-seeded executions against the authored scene pipeline.
 * Each case mutates one boundary artifact and records the first stage that
 * diverges from the clean execution.
 */
export function runLocalizationSuite(
  input: unknown,
  options: LocalizationPipelineOptions = {},
): LocalizationRun {
  const parsed = parseCases(input);
  const baselineResult = executePipeline(options);
  const baseline = baselineResult.ok ? baselineResult.value.evidence : emptyEvidence();
  const summary = baselineResult.ok ? baselineResult.value.summary : null;
  if (!parsed.ok || !baselineResult.ok) {
    return Object.freeze({
      fixtureValid: false,
      fixtureErrors: Object.freeze([
        ...(parsed.ok ? [] : parsed.errors),
        ...(baselineResult.ok ? [] : [baselineResult.error]),
      ]),
      total: 0,
      passed: 0,
      threshold: 28,
      baseline,
      pipeline: summary,
      observations: Object.freeze([]),
      counts: EMPTY_COUNTS,
      supported: 0,
      unsupported: 0,
      verified: false,
      pass: false,
    });
  }

  const observations = parsed.cases.map((candidate) =>
    observeCase(candidate, baselineResult.value, options),
  );
  const passed = observations.filter((observation) => observation.pass).length;
  const supported = observations.filter((observation) => observation.verified).length;
  const unsupported = observations.length - supported;
  const counts = Object.freeze({
    semantic: countLayer(parsed.cases, "semantic"),
    "cell-layout": countLayer(parsed.cases, "cell-layout"),
    "encoder-session": countLayer(parsed.cases, "encoder-session"),
  });
  return Object.freeze({
    fixtureValid: true,
    fixtureErrors: Object.freeze([]),
    total: observations.length,
    passed,
    threshold: 28,
    baseline,
    pipeline: summary,
    observations: Object.freeze(observations),
    counts,
    supported,
    unsupported,
    verified: unsupported === 0,
    pass: observations.length === 30 && passed >= 28,
  });
}
