import type { Feature } from "../feature.ts";
import { IntentLine } from "./view.tsx";

export const intent: Feature = {
  id: "intent",
  install({ slots, client, app }) {
    slots.declare("intent", () => <IntentLine client={client} app={app} />);
    slots.declare("intent", () => <IntentLine client={client} app={app} zen />, "minimal");
    return () => undefined;
  },
};
