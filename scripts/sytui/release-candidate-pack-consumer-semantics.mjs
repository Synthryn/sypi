import { consumerPointerHarnessSource } from "./release-candidate-pack-consumer-pointer.mjs";

export function consumerSemanticHarnessSource() {
  return `${consumerPointerHarnessSource()}
  const semanticCoverage = [
    clickRelease.value.pointer?.activated === true ? "activation" : null,
    clickPress.value.pointer?.event !== null && clickRelease.value.pointer?.ownerId === buttonCommandTarget.nodeId ? "hit-dispatch" : null,
    dragMove.value.pointer?.captured === true ? "pointer-capture" : null,
    dragCommands.length >= 1 && dragContexts.length >= 1 ? "drag-dispatch" : null,
    activationCommands.length === 1 && activationContexts.length === 1 && dragCommands.length >= 1 && dragContexts.length >= 1 ? "callback-counts" : null,
    clickRelease.value.command?.pointer?.pointerId === 11 && dragMove.value.command?.pointer?.pointerId === 12 ? "pointer-metadata" : null,
    touchPress.value.event.pointerId === 21 && touchPress.value.event.device === "touch" ? "touch-identity" : null,
    touchCancel.value.event.action === "cancel" && touchCancel.value.pointer?.cancelled === true ? "touch-cancel" : null,
    multiContact.ok === false && multiContact.error.code === "interaction-pointer-invalid" ? "touch-multi-contact" : null,
  ].filter((value) => value !== null);
  assert.deepEqual(semanticCoverage, REQUIRED_TAKEOVER_SEMANTICS, "packed takeover semantic coverage is incomplete");
  takeoverSemanticCoverage = semanticCoverage;
  takeoverSemanticEvidence = {
    activation: {
      activated: clickRelease.value.pointer?.activated === true,
      callbackCount: activationContexts.length,
      commandCount: activationCommands.length,
      hitDispatched: clickPress.value.pointer?.event !== null,
      pointer: {
        device: activationContexts[0].pointer?.device,
        phase: activationContexts[0].pointer?.phase,
        pointerId: activationContexts[0].pointer?.pointerId,
      },
      targetMatched: clickRelease.value.pointer?.ownerId === buttonCommandTarget.nodeId,
    },
    drag: {
      callbackCount: dragContexts.length,
      captured: dragMove.value.pointer?.captured === true,
      commandCount: dragCommands.length,
      hitDispatched: dragMove.value.pointer?.event !== null,
      pointer: {
        device: dragContexts[0].pointer?.device,
        phase: dragContexts[0].pointer?.phase,
        pointerId: dragContexts[0].pointer?.pointerId,
      },
      targetMatched: dragMove.value.pointer?.ownerId === buttonCommandTarget.nodeId,
    },
    touch: {
      cancelPhase: touchCancel.value.event.action,
      cancelled: touchCancel.value.pointer?.cancelled === true,
      contactPolicy: touchPress.value.event.contactPolicy,
      device: touchPress.value.event.device,
      identityPreserved: touchPress.value.event.pointerId === 21,
      multiContactRejected: multiContact.ok === false && multiContact.error.code === "interaction-pointer-invalid",
      pointerId: touchPress.value.event.pointerId,
    },
  };

`;
}
