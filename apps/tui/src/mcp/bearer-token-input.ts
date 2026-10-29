import { TextInputController } from "@sytui/controllers";

/** Discard the controller, not just its value: clearing text retains undo history. */
export function replaceBearerTokenController(previous?: TextInputController): TextInputController {
  previous?.dispose();
  return new TextInputController({ maxLength: 16_384, maxHistory: 1 });
}
