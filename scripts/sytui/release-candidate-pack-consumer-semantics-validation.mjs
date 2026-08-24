import { sameJson } from "./release-candidate-pack-support.mjs";

export const REQUIRED_CONSUMER_TAKEOVER_SEMANTICS = Object.freeze([
  "activation",
  "hit-dispatch",
  "pointer-capture",
  "drag-dispatch",
  "callback-counts",
  "pointer-metadata",
  "touch-identity",
  "touch-cancel",
  "touch-multi-contact",
]);

function requiredPositiveInteger(value, description) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`release candidate consumer takeover ${description} is invalid`);
  }
}

export function validateSemanticTakeoverEvidence(takeover) {
  if (!sameJson(takeover.semanticCoverage, REQUIRED_CONSUMER_TAKEOVER_SEMANTICS)) {
    throw new Error("release candidate consumer takeover semantic coverage is incomplete");
  }
  const semantic = takeover.semantic;
  if (semantic === null || typeof semantic !== "object") {
    throw new Error("release candidate consumer takeover semantic evidence is missing");
  }
  const activation = semantic.activation;
  if (
    activation === null ||
    typeof activation !== "object" ||
    activation.activated !== true ||
    activation.hitDispatched !== true ||
    activation.targetMatched !== true ||
    activation.pointer?.phase !== "release" ||
    activation.pointer?.device !== "mouse"
  ) {
    throw new Error("release candidate consumer takeover activation evidence is incomplete");
  }
  requiredPositiveInteger(activation.commandCount, "activation command count");
  requiredPositiveInteger(activation.callbackCount, "activation callback count");
  const drag = semantic.drag;
  if (
    drag === null ||
    typeof drag !== "object" ||
    drag.captured !== true ||
    drag.hitDispatched !== true ||
    drag.targetMatched !== true ||
    drag.pointer?.phase !== "move" ||
    drag.pointer?.device !== "mouse"
  ) {
    throw new Error("release candidate consumer takeover drag evidence is incomplete");
  }
  requiredPositiveInteger(drag.commandCount, "drag command count");
  requiredPositiveInteger(drag.callbackCount, "drag callback count");
  const touch = semantic.touch;
  if (
    touch === null ||
    typeof touch !== "object" ||
    touch.identityPreserved !== true ||
    touch.cancelled !== true ||
    touch.cancelPhase !== "cancel" ||
    touch.device !== "touch" ||
    touch.contactPolicy !== "single-primary" ||
    touch.multiContactRejected !== true
  ) {
    throw new Error("release candidate consumer takeover touch evidence is incomplete");
  }
  requiredPositiveInteger(touch.pointerId, "touch pointer identity");
}
