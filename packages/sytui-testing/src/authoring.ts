export {
  ADAPTER_CONFORMANCE_SCHEMA_REVISION,
  ADAPTER_TEST_KIT_REVISION,
  createAdapterManifest,
  decideAdapterSupportLabel,
  supportLabel,
  validateAdapterManifest,
  verifyAdapterManifest,
} from "./authoring-manifest.ts";
export type {
  AdapterManifestInput,
  AdapterManifestValidationOptions,
  AdapterSupportLabel,
  AdapterTestManifest,
  SupportLabelDecision,
  SupportLabelEvidence,
} from "./authoring-manifest.ts";
export {
  ADAPTER_FIXTURE_CORPUS,
  runAdapterConformance,
  runConformanceReport,
} from "./authoring-conformance.ts";
export type {
  AdapterActionResult,
  AdapterConformanceAdapter,
  AdapterConformanceOutput,
  AdapterConformanceReport,
  AdapterFixture,
  AdapterFixtureAction,
  AdapterFixtureAdapterResult,
  AdapterFixtureDifference,
} from "./authoring-conformance.ts";
