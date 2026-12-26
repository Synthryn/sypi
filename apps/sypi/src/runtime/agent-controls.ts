import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { addressControl } from "./address-control.ts";
import { askControl } from "./ask-control.ts";
import type { ControlResult, RuntimeControl } from "./control.ts";
import { jobControl } from "./job-control.ts";

/** The controls for what the agent's own tools wait on or leave running: questions and background jobs. */
export function agentControls(
  call: (method: string, params: ControlObject) => Promise<ControlResult>,
  request: (method: string, params: ControlObject) => Promise<unknown>,
): Pick<
  RuntimeControl,
  "answerAsk" | "holdAsk" | "cancelJob" | "jobOutput" | "readAddress" | "addressKinds"
> {
  return { ...askControl(call), ...jobControl(call, request), ...addressControl(request) };
}
