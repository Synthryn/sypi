import { createElement } from "react";
import type { SypiConfig } from "../../config/schema.ts";
import type { RuntimeControl } from "../../runtime/control.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { Store } from "../../state/create-store.ts";
import type { Feature } from "../feature.ts";
import { createRunControl, type RunControl } from "./model.ts";
import { StopLine } from "./view.tsx";

/**
 * The stop surface. It needs the runtime's control, which only `main` has, so unlike the other
 * features it is built per client and installed beside `FEATURES`; its action handlers go to
 * `registerDefaultActions`.
 */
export function runControlFeature(deps: {
  readonly client: ClientStore;
  readonly control: RuntimeControl;
  readonly config: Store<SypiConfig>;
}): { readonly feature: Feature; readonly run: RunControl } {
  const run = createRunControl(deps);
  const feature: Feature = {
    id: "run-control",
    install: ({ slots }) => {
      slots.declare("stop", () => createElement(StopLine, { client: deps.client, run }));
      return () => undefined;
    },
  };
  return { feature, run };
}
