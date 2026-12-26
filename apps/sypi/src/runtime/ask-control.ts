import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import type { ControlResult, RuntimeControl } from "./control.ts";

/** The control that answers the questions the model asked, over the runtime's `client.ask.answer` call. */
export function askControl(
  call: (method: string, params: ControlObject) => Promise<ControlResult>,
): Pick<RuntimeControl, "answerAsk" | "holdAsk"> {
  return {
    holdAsk: (askId) => call("client.ask.hold", { askId }),
    answerAsk: (askId, answer) =>
      call("client.ask.answer", {
        askId,
        answer: answer === null ? null : { selected: [...answer.selected], text: answer.text },
      }),
  };
}
