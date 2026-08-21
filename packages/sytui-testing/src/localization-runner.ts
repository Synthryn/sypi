import { renderScene } from "@sytui/core";

import {
  canonical,
  defaultEncoder,
  defaultWriter,
  encodeFrame,
  writeTransaction,
} from "./localization-encoding.ts";
import {
  isWriterDefect,
  layerForStage,
  mutateFrame,
  mutateReceipt,
  mutateScene,
  mutateTransaction,
  stageForCase,
  stageOrder,
} from "./localization-cases.ts";
import {
  CURSOR,
  type LocalizationCase,
  type LocalizationObservation,
  type LocalizationPipelineArtifacts,
  type LocalizationPipelineFailure,
  type LocalizationPipelineOptions,
  VIEWPORT,
} from "./localization-types.ts";

export function observeCase(
  candidate: LocalizationCase,
  baseline: LocalizationPipelineArtifacts,
  options: LocalizationPipelineOptions,
): LocalizationObservation {
  const intendedStage = stageForCase(candidate);
  const execution = executeDefect(candidate, baseline, options);
  const firstFailureStage = execution.failure?.stage ?? null;
  const firstFailureLayer = firstFailureStage === null ? null : layerForStage(firstFailureStage);
  const changedLayers = firstFailureLayer === null ? Object.freeze([]) : [firstFailureLayer];
  const intendedIndex = stageOrder(intendedStage);
  const failureIndex = firstFailureStage === null ? -1 : stageOrder(firstFailureStage);
  const unrelatedGoldenChurn =
    firstFailureStage === null ||
    failureIndex < intendedIndex ||
    firstFailureLayer !== candidate.layer;
  return Object.freeze({
    id: candidate.id,
    intendedLayer: candidate.layer,
    firstFailureLayer,
    firstFailureStage,
    intendedStage,
    changedLayers: Object.freeze(changedLayers),
    unrelatedGoldenChurn,
    evidenceStatus: candidate.evidenceStatus,
    verified: candidate.evidenceStatus !== "unavailable",
    pass: firstFailureStage === intendedStage && firstFailureLayer === candidate.layer,
  });
}

function executeDefect(
  candidate: LocalizationCase,
  baseline: LocalizationPipelineArtifacts,
  options: LocalizationPipelineOptions,
): { readonly failure: LocalizationPipelineFailure | null } {
  const scene =
    candidate.layer === "semantic" ? mutateScene(baseline.scene, candidate) : baseline.scene;
  if (canonical(scene) !== canonical(baseline.scene)) {
    return { failure: { stage: "scene", error: "scene differs from clean revision" } };
  }

  const rendered = renderScene(scene, { viewport: VIEWPORT, cursor: CURSOR });
  if (!rendered.ok) return { failure: { stage: "render", error: rendered.error.code } };
  let frame = rendered.value.frame;
  if (candidate.layer === "cell-layout") frame = mutateFrame(frame, candidate);
  if (canonical(frame) !== canonical(baseline.frame)) {
    return { failure: { stage: "cell-frame", error: "CellFrame differs from clean frame" } };
  }

  let transaction = encodeFrame(options.encoder ?? defaultEncoder, scene, frame);
  if (!transaction.ok) return { failure: transaction };
  if (candidate.layer === "encoder-session") {
    transaction = { ok: true, value: mutateTransaction(transaction.value, candidate) };
  }
  if (canonical(transaction.value) !== canonical(baseline.transaction)) {
    return { failure: { stage: "transaction", error: "transaction differs from clean frame" } };
  }

  const writer = writeTransaction(options.writer ?? defaultWriter, transaction.value);
  if (!writer.ok) return { failure: writer };
  const receipt =
    candidate.layer === "encoder-session" && isWriterDefect(candidate)
      ? mutateReceipt(writer.value, transaction.value, candidate)
      : writer.value;
  if (canonical(receipt) !== canonical(baseline.receipt)) {
    return { failure: { stage: "write", error: "writer receipt differs from clean write" } };
  }
  return { failure: null };
}
