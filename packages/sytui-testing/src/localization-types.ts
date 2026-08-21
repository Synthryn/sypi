import type { SceneRenderResult } from "@sytui/core";
import type { UIElement } from "@sytui/jsx";
import type { CellFrame, SceneSnapshot } from "@sytui/spec";

export type LocalizationLayer = "semantic" | "cell-layout" | "encoder-session";

export const LOCALIZATION_LAYERS: readonly LocalizationLayer[] = Object.freeze([
  "semantic",
  "cell-layout",
  "encoder-session",
]);

export type LocalizationStage = "scene" | "render" | "cell-frame" | "transaction" | "write";

export type LocalizationEvidenceStatus = "observed" | "derived" | "unavailable";

export interface LocalizationCase {
  readonly id: string;
  readonly layer: LocalizationLayer;
  readonly field: string;
  readonly defect: string;
  readonly claim: string;
  /** Whether this case has a runtime observation in the current harness. */
  readonly evidenceStatus: LocalizationEvidenceStatus;
}

export interface LocalizationEvidence {
  readonly semantic: Readonly<Record<string, string>>;
  readonly "cell-layout": Readonly<Record<string, string>>;
  readonly "encoder-session": Readonly<Record<string, string>>;
}

export interface LocalizationTransaction {
  readonly transactionId: string;
  readonly targetFrameId: string;
  readonly encodedBase64: string;
  readonly bytes: readonly number[];
  readonly writeBoundaries: readonly number[];
}

export interface LocalizationWriteReceipt {
  readonly acceptedByteOffset: number;
  readonly outcome: "accepted" | "short-write" | "failed";
}

export interface LocalizationEncoderInput {
  readonly scene: SceneSnapshot;
  readonly frame: CellFrame;
}

export type LocalizationEncoder = (input: LocalizationEncoderInput) => LocalizationTransaction;

export interface LocalizationWriterInput {
  readonly transaction: LocalizationTransaction;
}

export type LocalizationWriter = (input: LocalizationWriterInput) => LocalizationWriteReceipt;

export interface LocalizationPipelineOptions {
  /** Replace the deterministic transaction encoder to test a real boundary. */
  readonly encoder?: LocalizationEncoder;
  /** Replace the deterministic writer to test short writes and failures. */
  readonly writer?: LocalizationWriter;
}

export interface LocalizationPipelineSummary {
  readonly authoredKind: UIElement["kind"];
  readonly sceneRevision: string;
  readonly frameId: string;
  readonly frameColumns: number;
  readonly frameRows: number;
  readonly encodedByteLength: number;
  readonly acceptedByteOffset: number;
}

export interface LocalizationObservation {
  readonly id: string;
  readonly intendedLayer: LocalizationLayer;
  readonly firstFailureLayer: LocalizationLayer | null;
  readonly firstFailureStage: LocalizationStage | null;
  readonly intendedStage: LocalizationStage;
  readonly changedLayers: readonly LocalizationLayer[];
  readonly unrelatedGoldenChurn: boolean;
  /** Evidence status is separate from mutation localization: derived fields remain useful. */
  readonly evidenceStatus: LocalizationEvidenceStatus;
  readonly verified: boolean;
  /** True when the mutation stopped at its intended pipeline layer. */
  readonly pass: boolean;
}

export interface LocalizationRun {
  readonly fixtureValid: boolean;
  readonly fixtureErrors: readonly string[];
  readonly total: number;
  readonly passed: number;
  readonly threshold: number;
  readonly baseline: LocalizationEvidence;
  readonly pipeline: LocalizationPipelineSummary | null;
  readonly observations: readonly LocalizationObservation[];
  readonly counts: Readonly<Record<LocalizationLayer, number>>;
  readonly supported: number;
  readonly unsupported: number;
  /** False when any fixture case requires a boundary not implemented by this harness. */
  readonly verified: boolean;
  /** Mutation-localization gate; inspect verified before making runtime-support claims. */
  readonly pass: boolean;
}

export interface LocalizationPipelineArtifacts {
  readonly authored: UIElement;
  readonly scene: SceneSnapshot;
  readonly render: SceneRenderResult;
  readonly frame: CellFrame;
  readonly transaction: LocalizationTransaction;
  readonly receipt: LocalizationWriteReceipt;
  readonly evidence: LocalizationEvidence;
  readonly summary: LocalizationPipelineSummary;
}

export interface LocalizationPipelineFailure {
  readonly stage: LocalizationStage;
  readonly error: string;
}

export type LocalizationPipelineResult =
  | Readonly<{ readonly ok: true; readonly value: LocalizationPipelineArtifacts }>
  | Readonly<{
      readonly ok: false;
      readonly error: string;
      readonly stage: LocalizationStage;
    }>;

export const VIEWPORT = Object.freeze({ columns: 80, rows: 24 });
export const CURSOR = Object.freeze({ column: 0, row: 0, visible: false, shape: "block" as const });
export const SESSION_GENERATION = 1n;
export const SCENE_REVISION = 2n;
export const EMPTY_COUNTS = Object.freeze({ semantic: 0, "cell-layout": 0, "encoder-session": 0 });
