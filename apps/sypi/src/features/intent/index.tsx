import type { Feature } from "../feature.ts";
import { IntentLine } from "./view.tsx";

/** The activity line above the composer. */
export const intent: Feature = {
  id: "intent",
  install({ slots, client }) {
    slots.declare("intent", () => <IntentLine client={client} />);
    slots.declare("intent", () => <IntentLine client={client} zen />, ["zen", "minimal"]);
    return () => undefined;
  },
};
