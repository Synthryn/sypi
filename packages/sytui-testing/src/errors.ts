import type {
  ScenarioRunnerError,
  ScenarioRunnerErrorClass,
  ScenarioRunnerErrorCode,
  ScenarioRunnerResult,
} from "./types.ts";

export function scenarioFailure(
  code: ScenarioRunnerErrorCode,
  errorClass: ScenarioRunnerErrorClass,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
  causeCode: string | null = null,
): ScenarioRunnerResult<never> {
  const error: ScenarioRunnerError = Object.freeze({
    code,
    class: errorClass,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    causeCode,
  });
  return Object.freeze({ ok: false, error });
}

export function scenarioSuccess<Value>(value: Value): ScenarioRunnerResult<Value> {
  return Object.freeze({ ok: true, value });
}
