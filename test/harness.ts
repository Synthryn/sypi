/**
 * Legacy re-export shim: the shared extension-test harness now lives in the
 * product test tree (packages/coding-agent/test/harness.ts). Every existing
 * importer (`../../test/harness.ts` from extensions and root suites) keeps
 * resolving here unchanged.
 */
export {
  cleanupActiveHarnesses,
  createHarness,
  Harness,
  readTestProfile,
  testStatePath,
  writeTestProfile,
  type BlockResult,
  type CustomEntry,
  type ExecResult,
  type ModelInfo,
  type RecordedConfirmation,
  type RecordedMessage,
  type RecordedNotification,
  type RegisteredCommand,
  type RegisteredShortcut,
  type RegisteredTool,
  type TestProfile,
  type TestToggleGate,
  type ToolResultLike,
  type ToolResultPatch,
} from "../packages/coding-agent/test/harness.ts";
