import type { SceneRenderResult } from "@sytui/core";
import type { SceneSnapshot } from "@sytui/spec";

import {
  LOCALIZATION_LAYERS,
  type LocalizationEvidence,
  type LocalizationTransaction,
  type LocalizationWriteReceipt,
} from "./localization-types.ts";

export function serializeLocalizationEvidence(evidence: LocalizationEvidence): string {
  return LOCALIZATION_LAYERS.map(
    (layer) => `${JSON.stringify(layer)}:${serializeRecord(evidence[layer])}`,
  ).join(",");
}

export function evidenceFromArtifacts(
  scene: SceneSnapshot,
  render: SceneRenderResult,
  transaction: LocalizationTransaction,
  receipt: LocalizationWriteReceipt,
): LocalizationEvidence {
  const firstNode = scene.nodes[0];
  const firstSpan = render.frame.spans[0];
  const inputNode = scene.nodes.find((node) => node.kind === "Input");
  const text = render.accessibility.textualProjection.map((record) => record.text).join("|");
  const panelWidth = firstSpan?.width ?? 0;
  return Object.freeze({
    semantic: Object.freeze({
      revision: scene.revision,
      focusNode: render.accessibility.focusedNodeId ?? "none",
      actionId: firstNode?.bindings[0]?.actionId ?? "none",
      selection: inputNode?.props.kind === "input" ? inputNode.props.value : "none",
      errorCode: "none",
      cancellation: "none",
      generation: scene.sessionGeneration,
      portalOwner: "main",
      accessibleText: text,
      closeReason: "normal",
    }),
    "cell-layout": Object.freeze({
      viewportColumns: String(render.frame.columns),
      viewportRows: String(render.frame.rows),
      panelWidth: String(panelWidth),
      panelHeight: String(render.frame.rows),
      spanOwner: firstSpan?.semanticOwner ?? "none",
      clipRect: `0,0,${render.frame.columns},${render.frame.rows}`,
      styleId: render.frame.styles[0]?.id ?? "none",
      hitOwner: firstSpan?.hitOwner ?? "none",
      cursorIntent: render.frame.cursor?.visible === true ? "visible" : "hidden",
      unicodeWidth: String(firstSpan?.width ?? 0),
    }),
    "encoder-session": Object.freeze({
      route: "injected-writer",
      modeLease: "none",
      transactionId: transaction.transactionId,
      writeOffset: String(receipt.acceptedByteOffset),
      bytes: `encoded:${transaction.bytes.length}`,
      backpressure: receipt.outcome === "short-write" ? "waiting" : "none",
      capability: "text",
      cleanup: receipt.outcome === "accepted" ? "restored" : "pending",
      boundary: "encoder-to-writer",
      writerOutcome: receipt.outcome,
    }),
  });
}

export function emptyEvidence(): LocalizationEvidence {
  return Object.freeze({
    semantic: Object.freeze({}),
    "cell-layout": Object.freeze({}),
    "encoder-session": Object.freeze({}),
  });
}

function serializeRecord(record: Readonly<Record<string, string>>): string {
  const keys = Object.keys(record).toSorted();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${JSON.stringify(record[key])}`).join(",")}}`;
}
