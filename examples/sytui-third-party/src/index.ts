import {
  ADAPTER_FIXTURE_CORPUS,
  createAdapterManifest,
  type AdapterConformanceAdapter,
  type AdapterFixture,
  type AdapterFixtureAction,
  type AdapterTestManifest,
} from "@sytui/testing";

export const THIRD_PARTY_PACKAGE_ID = "example/sytui-third-party-headless" as const;
export const THIRD_PARTY_ADAPTER_ID = "third-party-headless" as const;

export interface HeadlessState {
  readonly selected: boolean;
  readonly value: string;
}

export interface HeadlessInput {
  readonly route: "keyboard" | "pointer";
  readonly commandId: string;
}

export type HeadlessActionResult =
  | Readonly<{ readonly ok: true; readonly state: HeadlessState }>
  | Readonly<{ readonly ok: false; readonly reason: "unsupported-command" }>;

export interface HeadlessLibrary {
  readonly manifest: AdapterTestManifest;
  readonly fixtures: readonly AdapterFixture[];
  createState(value?: string): HeadlessState;
  apply(state: HeadlessState, input: HeadlessInput): HeadlessActionResult;
  conformanceAdapter(): AdapterConformanceAdapter;
}

const FIXTURE_IDS = Object.freeze(ADAPTER_FIXTURE_CORPUS.map((fixture) => fixture.fixtureId));

const MANIFEST = createAdapterManifest({
  adapterId: THIRD_PARTY_ADAPTER_ID,
  adapterRevision: "0.1",
  artifactDigest: "a".repeat(64),
  artifactVersion: "0.1.0",
  fixtureIds: FIXTURE_IDS,
  keyboardPointerParity: true,
  licenseExpression: "MIT",
  lifecycleTrace: true,
  packageId: THIRD_PARTY_PACKAGE_ID,
  peerRange: null,
  publicImports: Object.freeze(["@sytui/testing"]),
  supportLabel: "supported",
});

export function createHeadlessLibrary(): HeadlessLibrary {
  return Object.freeze({
    manifest: MANIFEST,
    fixtures: ADAPTER_FIXTURE_CORPUS,
    createState(value = "ready"): HeadlessState {
      return Object.freeze({ selected: false, value });
    },
    apply(state: HeadlessState, input: HeadlessInput): HeadlessActionResult {
      if (input.commandId !== "third-party.activate") {
        return Object.freeze({ ok: false, reason: "unsupported-command" });
      }
      return Object.freeze({ ok: true, state: Object.freeze({ ...state, selected: true }) });
    },
    conformanceAdapter(): AdapterConformanceAdapter {
      return {
        manifest: MANIFEST,
        run: (fixture) => ({
          scene: fixture.scene,
          accessibility: { focusedNodeId: "2", nodes: ["1", "2"] },
          cellFrame: { columns: fixture.viewport.columns, rows: fixture.viewport.rows, cells: [] },
          actions: fixture.actions.map(actionResult),
          lifecycle: ["mount", "commit", "dispose"],
        }),
      };
    },
  });
}

function actionResult(action: AdapterFixtureAction) {
  return Object.freeze({
    actionId: action.actionId,
    commandId: action.commandId,
    keyboard: "completed" as const,
    pointer: "completed" as const,
  });
}
