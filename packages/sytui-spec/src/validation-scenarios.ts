import type { JsonValue } from "./json.ts";
import { validateCapabilitySnapshot } from "./validation-terminal.ts";
import {
  asJsonArray,
  asJsonObject,
  crossReferenceIssue,
  internalShapeIssue,
  orderedIssue,
  stringField,
  type ValidationIssue,
  uint64Field,
} from "./validation-shared.ts";

export function validateScenario(value: JsonValue): ValidationIssue | null {
  const scenario = asJsonObject(value);
  const route = asJsonObject(scenario?.routeEvidence);
  const routeGeneration = stringField(route, "routeGeneration");
  const events = asJsonArray(scenario?.events);
  if (scenario === null || routeGeneration === null || events === null)
    return internalShapeIssue("$");
  const capabilityIssue = validateCapabilitySnapshot(scenario.capabilitySnapshot, routeGeneration);
  if (capabilityIssue !== null) return capabilityIssue;
  let previousSequence = -1n;
  let previousTime = -1n;
  for (let index = 0; index < events.length; index += 1) {
    const event = asJsonObject(events[index]);
    const sequence = uint64Field(event, "sequence");
    const time = uint64Field(event, "virtualTimeMicros");
    if (sequence === null || time === null) return internalShapeIssue(`$.events[${index}]`);
    if (sequence <= previousSequence || time < previousTime)
      return orderedIssue(`$.events[${index}]`);
    previousSequence = sequence;
    previousTime = time;
    if (event?.kind === "resize" && event.routeGeneration !== routeGeneration) {
      return crossReferenceIssue(
        `$.events[${index}].routeGeneration`,
        "the current scenario route generation",
      );
    }
  }
  return null;
}
