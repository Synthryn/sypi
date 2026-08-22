import { createHash } from "node:crypto";

import {
  ADAPTER_FIXTURE_CORPUS,
  createAdapterManifest,
  type AdapterConformanceAdapter,
  type AdapterFixture,
  type AdapterFixtureAction,
  type AdapterTestManifest,
} from "@sytui/testing";
import { Button, Stack, Text } from "@sytui/ui";
import {
  createApp,
  type AppSource,
  type SytuiApp,
  type SytuiAppOptions,
  type UIActionContext,
  type UIElement,
} from "sytui";

export const THIRD_PARTY_PACKAGE_ID = "example/sytui-third-party-headless" as const;
export const THIRD_PARTY_ADAPTER_ID = "third-party-headless" as const;
export const THIRD_PARTY_ARTIFACT_PAYLOAD =
  "example/sytui-third-party-headless\u00000.1.0\u0000sytui.core:0.4\u0000third-party-headless:0.1" as const;
export const THIRD_PARTY_ARTIFACT_DIGEST = createHash("sha256")
  .update(THIRD_PARTY_ARTIFACT_PAYLOAD, "utf8")
  .digest("hex");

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

export interface ThirdPartyTerminalSnapshot {
  readonly activated: boolean;
  readonly lastInputRoute: "keyboard" | "pointer" | null;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
}

export type ThirdPartyTerminalOptions = Omit<
  SytuiAppOptions<ThirdPartyTerminalSnapshot>,
  "actions" | "inputBinding" | "inputBindings" | "interactionOptions" | "source"
>;

export interface ThirdPartyTerminalApp {
  readonly app: SytuiApp<ThirdPartyTerminalSnapshot>;
  readonly source: AppSource<ThirdPartyTerminalSnapshot>;
  readonly snapshot: () => ThirdPartyTerminalSnapshot;
}

const FIXTURE_IDS = Object.freeze(ADAPTER_FIXTURE_CORPUS.map((fixture) => fixture.fixtureId));

const MANIFEST = createAdapterManifest({
  adapterId: THIRD_PARTY_ADAPTER_ID,
  adapterRevision: "0.1",
  artifactDigest: THIRD_PARTY_ARTIFACT_DIGEST,
  artifactVersion: "0.1.0",
  fixtureIds: FIXTURE_IDS,
  keyboardPointerParity: true,
  licenseExpression: "MIT",
  lifecycleTrace: true,
  packageId: THIRD_PARTY_PACKAGE_ID,
  peerRange: null,
  publicImports: Object.freeze(["@sytui/testing", "@sytui/ui", "sytui"]),
  supportLabel: "supported",
});

/**
 * Build a small independent application through the public facade. The
 * injected streams remain caller-owned, which makes the same consumer usable
 * with a real POSIX terminal or a deterministic PTY-like test stream.
 */
export function createThirdPartyTerminalApp(
  options: ThirdPartyTerminalOptions,
): ThirdPartyTerminalApp {
  let activated = false;
  let lastInputRoute: ThirdPartyTerminalSnapshot["lastInputRoute"] = null;
  let viewport: Readonly<{ readonly columns: number; readonly rows: number }> = Object.freeze({
    columns: 80,
    rows: 24,
  });
  let disposed = false;
  const listeners = new Set<() => void>();

  const snapshot = (): ThirdPartyTerminalSnapshot =>
    Object.freeze({ activated, lastInputRoute, viewport });
  const notify = (): void => {
    if (disposed) return;
    for (const listener of listeners) listener();
  };
  const source: AppSource<ThirdPartyTerminalSnapshot> = {
    getSnapshot: snapshot,
    subscribe(listener) {
      if (disposed) return () => undefined;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    render: (state, context) => {
      viewport = context?.viewport ?? viewport;
      return renderThirdPartySurface(state);
    },
    dispose: () => {
      disposed = true;
      listeners.clear();
    },
  };
  const actions = Object.freeze({
    "third-party.activate": (context: UIActionContext): void => {
      if (disposed) return;
      activated = true;
      lastInputRoute = context.inputRoute === "keyboard" ? "keyboard" : "pointer";
      notify();
    },
  });
  const app = createApp({
    ...options,
    actions,
    source,
  });
  return Object.freeze({ app, source, snapshot });
}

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

function renderThirdPartySurface(state: ThirdPartyTerminalSnapshot): UIElement {
  return Stack({
    id: 1n,
    label: "third-party surface",
    children: [
      Text({
        id: 2n,
        text: state.activated ? "activated" : "ready",
        tone: state.activated ? "success" : "muted",
      }),
      Button({
        id: 3n,
        label: "activate",
        commandId: "third-party.activate",
        children: Text({ text: "activate" }),
      }),
    ],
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
