export const ROOT_EXCLUSIONS = Object.freeze([
  "packages/sytui",
  "packages/sytui-*",
  "scripts/sytui/**",
  "test/sytui-*",
  "benchmarks/sytui/**",
  "examples/sytui-third-party/**",
  "examples/sytui-second-consumer/**",
  "examples/sytui-independent-conformance/**",
  "spec/sytui/**",
  "tsconfig.sytui.json",
  ".github/workflows/sytui-*.yml",
]);

export const NESTED_LINT_CONFIG = "packages/sytui-oxlint.json";
export const POLICY_FILES = Object.freeze([
  "scripts/sytui/check-boundaries.mjs",
  "scripts/sytui/check-errors.mjs",
  "scripts/sytui/error-policy-vectors.json",
]);
export const QUALITY_LANES = Object.freeze([
  ["scripts", "scripts/sytui"],
  ["benchmarks", "benchmarks/sytui"],
  ["examples-third-party", "examples/sytui-third-party"],
  ["examples-second-consumer", "examples/sytui-second-consumer"],
  ["examples-independent-conformance", "examples/sytui-independent-conformance"],
  ["spec", "spec/sytui"],
  ["workflow", ".github/workflows"],
]);
export const CODE_EXTENSIONS = /\.(?:js|mjs|ts|tsx)$/u;
export const GENERATED_DATA_PATH = /^scripts\/sytui\/[A-Za-z0-9._-]+\.generated-data\.mjs$/u;
export const GENERATED_DATA_HEADER = /^\/\/\s*@generated\s+data\b/u;
export const AMBIENT_IO_BOUNDARY_FILES = new Set([
  "packages/sytui-host-node/src/terminal-factory.ts",
  "packages/sytui-host-node/test/terminal-factory.test.ts",
  "packages/sytui/scripts/pack-check.mjs",
  "packages/sytui-spec/test/packed-import.test.mjs",
]);
